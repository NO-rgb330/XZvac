import * as Comlink from 'comlink';
import { fatalMessage, missingFeatures } from './boot/assert';
import { formatMB, idleGovernor, memoryMB } from './boot/idle';
import { acquireWriterLock } from './boot/lock';
import { createSplash, SPLASH_STEP_MS, SPLASH_TOTAL_MS } from './boot/splash';
import { applyUpdate as applySwUpdate, checkForUpdate, ensureIsolated, onUpdateReady } from './boot/sw';
import type {
  BootReport,
  ClientInfo,
  ClientPerf,
  CoreApi,
  EditRequest,
  EditResult,
  ImportItem,
  KeyStream,
  MainApi,
  PreviewRequest,
  PromptOpenRequest,
  ScreenKind,
  TabOpenRequest,
  TabOpenResult,
  ToolTabKind,
} from './shell/protocol';
import type { BiosFrame, BiosRequest, BiosResult, CheckResult, VerifyHost, VerifyReport } from './shell/verify-format';
import type { Workspace } from './ui/workspace';
import { toDisplay } from './shell/paths';
import { themeFor } from './terminal/theme';
import { createTerminal, loadVgaFont, type TerminalHandle } from './terminal/terminal';
import { FrameWriter } from './terminal/writer';
import { LineEditor } from './terminal/editor';
import { History } from './terminal/history';
import { Notepad } from './ui/editor-overlay';
import { Preview } from './ui/preview';
import { ScreenBridge } from './ui/screen-bridge';
import {
  filesFromHandles,
  installDropZone,
  onUploadsChange,
  setUploads,
  uploadsEnabled,
} from './ui/upload-gate';

/** Set when a fatal startup message replaces the splash, so the intro timer never hides it. */
let fatalSplash = false;
/** Lets the outermost catch open the recovery box even when main() throws early. */
let reportFatal: ((message: string) => void) | undefined;
const LOCKED_MESSAGE =
  'XZvac is already open in another tab.\nPress Y to move it here (the other tab will stop), or close this tab.';

interface CoreHandle {
  api: Comlink.Remote<CoreApi>;
  worker: Worker;
}

/** Tool tabs that use CSS variables follow the terminal theme. */
function setHexTheme(bg: string, fg: string): void {
  const style = document.documentElement.style;
  style.setProperty('--hx-bg', bg);
  style.setProperty('--hx-fg', fg);
}

function startCore(onError: (message: string) => void): CoreHandle {
  const worker = new Worker(new URL('./shell/core.worker.ts', import.meta.url), { type: 'module', name: 'xzvac-core' });
  worker.addEventListener('error', (e) => onError(e.message || 'The core worker script could not be loaded or stopped unexpectedly.'));
  worker.addEventListener('messageerror', () => onError('The core worker sent a message this page could not read.'));
  return { api: Comlink.wrap<CoreApi>(worker), worker };
}

async function main(): Promise<void> {
  const splash = createSplash();
  const splashShownAt = performance.now();
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The one-time reload that lets the service worker add COOP/COEP must not replay the
  // intro (that would look like the animation looping for twice as long).
  let isolationReload = false;
  try {
    isolationReload = sessionStorage.getItem('xz-reloaded') === '1';
  } catch {
    /* storage may be blocked */
  }
  // --------------------------------------------------------------- recovery box
  // Shown when XZvac reports an error. It accepts exactly one command, `launch help`,
  // which runs the independent self-check and lists what to do. Loaded lazily.
  let recoveryOpen = false;
  let shuttingDown = false;
  let onRecoveryClosed: () => void = () => undefined;
  const showRecovery = (message: string, opts: { fatal?: boolean } = {}): void => {
    recoveryOpen = true;
    void import('./ui/recovery')
      .then(({ openRecovery }) => {
        openRecovery({
          message,
          fatal: !!opts.fatal,
          runHelp: async () => (await import('./boot/verify-client')).recoveryHelpText(),
          onClose: () => {
            recoveryOpen = false;
            onRecoveryClosed();
          },
        });
      })
      .catch(() => {
        /* the recovery chunk could not load; the splash or terminal message remains */
        recoveryOpen = false;
      });
  };
  reportFatal = (message) => showRecovery(`${message}\n\nType "launch help" in this box, or reload the page.`, { fatal: true });

  const missing = missingFeatures();
  if (missing.length) {
    splash.showMessage(fatalMessage(missing));
    reportFatal(fatalMessage(missing));
    return;
  }

  const reportUnexpected = (message: string): void => {
    if (shuttingDown || recoveryOpen) return;
    if (/ResizeObserver loop/i.test(message) || /\bAbortError\b/.test(message)) return;
    showRecovery(
      `XZvac hit an unexpected error:\n${message}\n\nYour files are still in this browser's storage. Type "launch help" in this box for recovery steps, or reload.`,
      { fatal: false },
    );
  };
  window.addEventListener('error', (e) => {
    // Resource load failures carry no message; only report real script errors.
    const msg = e.message || (e.error as Error | undefined)?.message || '';
    if (msg) reportUnexpected(msg);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason as { message?: string } | undefined;
    reportUnexpected(reason?.message ? String(reason.message) : String(e.reason ?? 'Unknown error'));
  });

  const handleCoreError = (message: string): void => {
    if (shuttingDown) return;
    if (!bootFinished) stopSplashTimers();
    showRecovery(
      `XZvac's core worker stopped unexpectedly.\n${message}\n\nYour files are still in this browser's storage. Type "launch help" in this box and reload.`,
      { fatal: !bootFinished },
    );
  };

  // Splash lifecycle: the intro ends exactly once, no later than the 5 second cap,
  // whether or not boot has finished. Keys pressed meanwhile are buffered for the prompt.
  let splashClosed = false;
  let splashDone = false;
  let splashTimer: ReturnType<typeof setTimeout> | undefined;
  let stepTimer: ReturnType<typeof setTimeout> | undefined;
  let bootFinished = false;
  let promptStarted = false;
  const typedDuringSplash: string[] = [];

  // Start the 5 second clock now, before waiting for the service worker or the core.
  // On the isolation reload pass there is no intro at all: the first pass already showed it.
  const introMs = isolationReload ? 0 : reduceMotion ? 800 : SPLASH_TOTAL_MS;
  if (isolationReload) document.body.classList.add('splash-off');
  armSplashTimer(introMs);
  if (!isolationReload && !reduceMotion) {
    stepTimer = setTimeout(() => {
      if (!splashClosed) splash.setStep('Starting XZvac and loading your files...');
    }, SPLASH_STEP_MS);
  }

  const perf0 = performance.now();
  const longTasks: number[] = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) longTasks.push(e.duration);
      if (longTasks.length > 300) longTasks.splice(0, longTasks.length - 300);
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    /* longtask timing needs isolation; perf simply reports none */
  }

  const isolatedP = ensureIsolated();
  const fontP = loadVgaFont();
  const core = startCore(handleCoreError);
  const isolated = await isolatedP;
  const fontOk = await fontP;

  // ------------------------------------------------------------ single writer
  let haveLock = await acquireWriterLock(false);
  if (!haveLock) {
    // The "already open" message must stay until the user answers, so pause the intro timer.
    stopSplashTimers();
    showLocked(splash);
    await waitForY();
    haveLock = await acquireWriterLock(true);
    if (!haveLock) {
      splash.showMessage('Could not take over from the other tab. Close this tab and try again.');
      showRecovery(
        'XZvac could not take over from the other tab. Close the other XZvac tab if it is still open, then reload this page.',
        { fatal: true },
      );
      return;
    }
    // Takeover accepted: close the message splash now; the prompt appears when boot finishes.
    onSplashClosed();
  } else {
    // First boot: the splash art is already inline.
    splash.refreshArt();
  }

  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // ------------------------------------------------------------------ splash keys
  window.addEventListener(
    'keydown',
    (e) => {
      if (splashDone) return;
      if (e.key === 'Enter') typedDuringSplash.push('\r');
      else if (e.key === 'Backspace') typedDuringSplash.push('\x7f');
      else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typedDuringSplash.push(e.key);
      if (e.key === ' ' || e.key === 'Tab') e.preventDefault();
    },
    true,
  );

  // -------------------------------------------------------------- terminal + UI
  let fontSize = 16;

  const termHost = document.getElementById('term') as HTMLElement;
  const handle: TerminalHandle = createTerminal(termHost, { fontSize });
  const term = handle.term;
  const writer = new FrameWriter(term);
  const screens = new ScreenBridge();
  const preview = new Preview();
  onRecoveryClosed = () => {
    if (!shuttingDown && !screens.active) term.focus();
  };
  // Full-screen BIOS overlay: frames from the verify worker are rendered in order.
  let biosRenderChain: Promise<void> = Promise.resolve();
  const renderBiosFrame = (frame: BiosFrame | null): Promise<void> => {
    biosRenderChain = biosRenderChain
      .then(async () => {
        if (shuttingDown) return;
        const mod = await import('./ui/bios-screen');
        mod.renderBios(frame, (key) => {
          screens.push(key);
        });
      })
      .catch(() => undefined);
    return biosRenderChain;
  };

  let unsavedJobs = false;
  let notepadDirty = false;
  let tabDirty = false;
  window.addEventListener('beforeunload', (e) => {
    if (unsavedJobs || notepadDirty || tabDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  const notepad = new Notepad(
    (dirty) => {
      notepadDirty = dirty;
    },
    {
      async saveNew(name, text, eol, bom) {
        const res = await core.api.tabWriteText(null, name, text, eol, bom);
        return res.ok ? { ok: true, name: res.name, path: res.path } : { ok: false, error: res.error };
      },
      async saveExisting(path, text, eol, bom) {
        const name = path.slice(path.lastIndexOf('/') + 1);
        const res = await core.api.tabWriteText(path, name, text, eol, bom);
        return res.ok ? { ok: true, name: res.name, path: res.path } : { ok: false, error: res.error };
      },
      async openExisting(name) {
        let path = name.replace(/\\/g, '/');
        if (!path.startsWith('/home/user/')) path = '/home/user/' + path.replace(/^\/+/, '');
        const res = await core.api.tabReadText(path);
        return res.ok
          ? { ok: true, name: res.name, path: res.path, text: res.text, eol: res.eol, bom: res.bom, readOnly: res.readOnly }
          : { ok: false, error: res.error };
      },
    },
  );

  // Tabs (Notepad, Media player, Summariser) live in a lazily loaded chunk so the
  // core command line bundle stays inside its size budget.
  let workspace: Workspace | undefined;
  let workspaceLoading: Promise<Workspace> | undefined;
  const ensureWorkspace = (): Promise<Workspace> => {
    if (workspace) return Promise.resolve(workspace);
    workspaceLoading ??= import('./ui/workspace').then(({ createWorkspace }) => {
      const w = createWorkspace({
        core: core.api as unknown as CoreApi,
        onDirtyChange: (dirty) => {
          tabDirty = dirty;
        },
        onShowCmd: () => {
          idlePoke();
          term.focus();
          requestAnimationFrame(() => {
            if (shuttingDown) return;
            handle.fit();
            void core.api.resize(term.cols, term.rows);
            term.focus();
          });
        },
      });
      workspace = w;
      return w;
    });
    return workspaceLoading;
  };
  document.getElementById('tab-add')?.addEventListener('click', (e) => {
    e.stopPropagation();
    void ensureWorkspace().then((w) => w.toggleMenu());
  });

  let cwd = '/home/user';
  let promptMode: 'cmd' | 'unix' = 'cmd';
  let splashSettingOn = true;

  const promptText = (): string => {
    if (promptMode === 'unix') {
      const shown = cwd === '/home/user' ? '~' : cwd.startsWith('/home/user/') ? '~' + cwd.slice('/home/user'.length) : cwd;
      return `${shown} $ `;
    }
    return `${toDisplay(cwd)}>`;
  };

  let lastMemoryMB: number | undefined;
  let readyColdMs: number | undefined;
  let readyWarmMs: number | undefined;
  let cold = true;
  try {
    cold = !sessionStorage.getItem('xzvac-booted');
  } catch {
    /* storage blocked: treat every start as cold */
  }

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const pasteFromClipboard = (): void => {
    const clip = navigator.clipboard;
    if (!clip || typeof clip.readText !== 'function') return;
    clip.readText().then(
      (text) => {
        if (text && !screens.active && !shuttingDown) editor.paste(text);
      },
      () => {
        /* permission denied or no gesture; nothing to paste */
      },
    );
  };

  const host = {
    write: (s: string) => writer.write(s),
    submit: async (line: string) => {
      if (shuttingDown) return;
      try {
        const res = await core.api.exec(line);
        cwd = res.cwd;
      } catch {
        writer.write('XZvac lost its connection to the core worker. Save a backup in a new tab if you can.\n');
        showRecovery(
          'XZvac lost its connection to the core worker. Your files are still in this browser\'s storage.\n\nType "launch help" in this box for recovery steps, then reload.',
          { fatal: false },
        );
      }
      try {
        const hist = await core.api.getHistory();
        editor.setHistory(hist);
      } catch {
        /* history is a convenience */
      }
      idlePoke();
      if (updateWaiting && !updateNotified) {
        updateNotified = true;
        setTimeout(() => editor.notice("A new version of XZvac is ready. Type 'update' to restart with it."), 0);
      }
    },
    interrupt: () => {
      void core.api.cancel();
    },
    complete: (line: string, cursor: number) => core.api.complete(line, cursor),
    prompt: promptText,
    cols: () => term.cols,
    started: () => undefined,
    pasteClipboard: pasteFromClipboard,
    screenActive: () => screens.active,
  };

  const history = new History();
  const editor = new LineEditor(host, history.all());

  // ------------------------------------------------------------ splash lifecycle
  function stopSplashTimers(): void {
    if (splashTimer !== undefined) {
      clearTimeout(splashTimer);
      splashTimer = undefined;
    }
    if (stepTimer !== undefined) {
      clearTimeout(stepTimer);
      stepTimer = undefined;
    }
  }

  /** Close the splash once. If boot has already printed the banner, start the prompt now. */
  function onSplashClosed(): void {
    if (splashClosed || fatalSplash) return;
    splashClosed = true;
    splashDone = true;
    stopSplashTimers();
    splash.hide();
    if (bootFinished) void enterPrompt();
  }

  /** Arrange for the splash to close when `ms` have passed since it first appeared. */
  function armSplashTimer(ms: number): void {
    if (splashTimer !== undefined) clearTimeout(splashTimer);
    const remaining = Math.max(0, ms - (performance.now() - splashShownAt));
    splashTimer = setTimeout(() => {
      splashTimer = undefined;
      onSplashClosed();
    }, remaining);
  }

  let verifyRunning = false;
  let autoVerifyOn = true;
  /**
   * Background self-check in the independent verify worker shortly after the prompt
   * appears. Only hard failures (missing blobs, index damage, missing files) open the
   * recovery box; warnings such as orphan blobs stay silent until `verify` is run.
   */
  async function autoVerify(): Promise<void> {
    if (verifyRunning || shuttingDown || recoveryOpen) return;
    verifyRunning = true;
    try {
      const { runVerify } = await import('./boot/verify-client');
      const report = await runVerify(false);
      if (shuttingDown || recoveryOpen) return;
      if (report.counts.fail > 0) {
        const first = [...report.works, ...report.fetched, ...report.filesystem].find((i) => i.status === 'fail');
        showRecovery(
          `XZvac's self-check found ${report.counts.fail} problem${report.counts.fail === 1 ? '' : 's'}:\n${first ? `${first.label}: ${first.value}` : 'see the verify command.'}\n\nType "launch help" in this box for details and next steps.`,
          { fatal: false },
        );
      }
    } catch (e) {
      if (!shuttingDown && !recoveryOpen) {
        showRecovery(
          `XZvac's self-check could not run:\n${(e as Error)?.message ?? String(e)}\n\nType "launch help" in this box for recovery steps, or reload.`,
          { fatal: false },
        );
      }
    } finally {
      verifyRunning = false;
    }
  }

  let freshnessRunning = false;
  async function refreshOfflineBadge(): Promise<void> {
    const badge = document.getElementById('offline-badge');
    if (!badge || shuttingDown || freshnessRunning) return;
    freshnessRunning = true;
    try {
      const { runFreshness } = await import('./boot/verify-client');
      const f = await runFreshness();
      badge.hidden = false;
      badge.className = !f.version || f.total === 0 ? 'bad' : f.missing > 0 ? 'bad' : !f.cacheActive ? 'warn' : 'ok';
      badge.textContent = !f.version || f.total === 0
        ? 'Offline: unknown'
        : f.missing > 0
          ? `Offline: missing ${f.missing}`
          : !f.cacheActive
            ? 'Offline: stale'
            : 'Offline: fresh';
      badge.title = `Offline copy ${f.version ?? 'unknown'}: ${f.cached}/${f.total} asset${f.total === 1 ? '' : 's'} cached; cache ${f.cacheName ?? 'none'}${f.cacheActive ? ' (active)' : ' (stale)'}; controller ${f.controlled ? 'yes' : 'no'}.`;
    } catch (e) {
      badge.hidden = false;
      badge.className = 'warn';
      badge.textContent = 'Offline: unavailable';
      badge.title = `Could not read the offline cache: ${(e as Error)?.message ?? String(e)}`;
    } finally {
      freshnessRunning = false;
    }
  }

  /** Runs once, after both the splash has closed and the boot banner has been painted. */
  async function enterPrompt(): Promise<void> {
    if (promptStarted || !bootFinished || !splashClosed) return;
    promptStarted = true;
    term.focus();
    editor.start();
    try {
      history.set(await core.api.getHistory());
      editor.setHistory(history.all());
    } catch {
      /* history is a convenience */
    }
    // Replay anything typed during the splash into the prompt.
    for (const k of typedDuringSplash) {
      if (k === '\r') break;
      await editor.key(k);
    }
    typedDuringSplash.length = 0;
    try {
      sessionStorage.setItem('xzvac-booted', '1');
    } catch {
      /* ignore */
    }
    // Load the tab tools in the background so the + button and launch react at once.
    setTimeout(() => {
      if (!shuttingDown) void ensureWorkspace().catch(() => undefined);
    }, 60);
    // Independent self-check once the prompt is up and boot traffic has settled (verify.auto).
    setTimeout(() => {
      if (!shuttingDown && autoVerifyOn) void autoVerify();
      if (!shuttingDown) void refreshOfflineBadge();
    }, 4500);
    window.addEventListener('online', () => void refreshOfflineBadge());
    // Idle work after boot: memory sample, update check, orphan scan happens in core.releaseIdle.
    setTimeout(() => {
      if (!shuttingDown) void measureMemory();
    }, 35_000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !shuttingDown) void checkForUpdate();
    });
    setTimeout(() => {
      if (!shuttingDown) void checkForUpdate();
    }, 20_000);
  }

  // Read-only hook for the automated tests: the WebGL renderer keeps no text in the DOM.
  Object.defineProperty(window, '__xzvac', {
    value: {
      ready: () => splashDone,
      busy: () => !splashDone || editor.isBusy || screens.active,
      text(): string {
        const buf = term.buffer.active;
        const lines: string[] = [];
        for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '');
        // Trailing blank viewport rows are not content.
        return lines.join('\n').replace(/\n+$/, '');
      },
      screen(): string {
        const buf = term.buffer.active;
        const lines: string[] = [];
        for (let i = buf.viewportY; i < buf.viewportY + term.rows; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '');
        return lines.join('\n');
      },
      alt: () => term.buffer.active.type === 'alternate',
      activeTab: () => workspace?.activeTab() ?? 'cmd',
      tabs: () => workspace?.tabs() ?? ['cmd'],
    },
  });

  // ------------------------------------------------------------- terminal keys
  term.onData((data) => {
    if (shuttingDown) return;
    idlePoke();
    if (screens.active) screens.push(data);
    else void editor.key(data);
  });

  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const key = ev.key.toLowerCase();
    if (ev.ctrlKey && ev.shiftKey && key === 'c') {
      const sel = term.getSelection();
      if (sel) void copyText(sel);
      return false;
    }
    if (ev.ctrlKey && ev.shiftKey && key === 'v') {
      pasteFromClipboard();
      return false;
    }
    if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && key === 'c' && term.hasSelection()) {
      void copyText(term.getSelection());
      return false;
    }
    return true;
  });

  termHost.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (term.hasSelection()) void copyText(term.getSelection());
    else pasteFromClipboard();
    term.focus();
  });

  // Keep browser shortcuts from stealing nano's keys while a screen is open.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!screens.active) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey && !e.shiftKey && !e.altKey && ['o', 'f', 'k', 'u', 'x'].includes(key)) {
        e.preventDefault();
      }
      if (e.key === 'F6') e.preventDefault();
    },
    true,
  );

  // Keep the core worker informed about the grid size.
  let resizeFrame = 0;
  term.onResize(({ cols, rows }) => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      void core.api.resize(cols, rows);
      if (!editor.isBusy) editor.redraw();
    });
  });

  // ---------------------------------------------------------------- tab bar status
  const badge = document.getElementById('uploads-badge') as HTMLElement;
  onUploadsChange((on) => {
    badge.hidden = !on;
  });

  installDropZone(
    (handles) => {
      void filesFromHandles(handles).then((files) => {
        if (!files.length) return;
        const items: ImportItem[] = files.map((f) => (f.path ? { file: f.file, path: f.path } : { file: f.file }));
        void core.api.importFiles(items);
      });
    },
    (text) => editor.notice(text),
    document.getElementById('drop-overlay') as HTMLElement,
  );

  // ------------------------------------------------------------------ MainApi
  let updateWaiting = false;
  let updateNotified = false;
  onUpdateReady(() => {
    updateWaiting = true;
  });

  const evalWorker = (code: string, timeoutMs: number): Promise<string> =>
    new Promise<string>((resolve) => {
      let worker: Worker;
      try {
        worker = new Worker('./eval-worker.js');
      } catch (e) {
        resolve(`Could not start the eval worker: ${(e as Error).message}`);
        return;
      }
      let settled = false;
      const finish = (text: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          worker.terminate();
        } catch {
          /* already gone */
        }
        resolve(text);
      };
      const timer = setTimeout(() => finish(`Stopped after ${Math.round(timeoutMs / 1000)} s (it may have been stuck in a loop).`), timeoutMs);
      worker.onmessage = (e: MessageEvent<{ ok: boolean; value: string }>) => {
        finish(e.data.ok ? e.data.value : `Error: ${e.data.value}`);
      };
      worker.onerror = (e) => finish(`Error: ${e.message || 'the eval worker failed'}`);
      worker.postMessage({ code });
    });

  const measureMemory = async (): Promise<void> => {
    const mb = await memoryMB();
    if (mb !== undefined) lastMemoryMB = mb;
  };

  let idlePoke: () => void = () => undefined;

  const mainApi: MainApi = {
    write(chunk: string) {
      writer.write(chunk);
    },
    progress(jobId: number, done: number, total: number, label: string) {
      void jobId;
      if (done < 0 || total <= 0) {
        writer.write('\r\x1b[K');
        return;
      }
      const pct = Math.min(100, Math.floor((done / total) * 100));
      const filled = Math.round((pct / 100) * 20);
      const bar = '#'.repeat(filled) + '\u00b7'.repeat(20 - filled);
      writer.write(`\r\x1b[K${label} [${bar}] ${String(pct).padStart(3)}% ${done}/${total}`);
      if (done >= total) writer.write('\n');
    },
    async confirm(question: string): Promise<boolean> {
      idlePoke();
      const wasBusy = editor.isBusy;
      const answer = await editor.askYesNo(question);
      if (!wasBusy) editor.start();
      return answer;
    },
    async promptLine(question: string): Promise<string> {
      idlePoke();
      const wasBusy = editor.isBusy;
      const answer = await editor.promptLine(question);
      if (!wasBusy) editor.start();
      return answer;
    },
    async pickFiles(opts: { multiple: boolean; accept?: string }): Promise<File[]> {
      idlePoke();
      return new Promise<File[]>((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = opts.multiple;
        if (opts.accept) input.accept = opts.accept;
        input.style.display = 'none';
        document.body.append(input);
        let settled = false;
        const finish = (files: File[]) => {
          if (settled) return;
          settled = true;
          input.remove();
          resolve(files);
        };
        input.addEventListener('change', () => finish(Array.from(input.files ?? [])));
        input.addEventListener('cancel', () => finish([]));
        input.click();
      });
    },
    async pickFolder(): Promise<ImportItem[]> {
      idlePoke();
      return new Promise<ImportItem[]>((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.webkitdirectory = true;
        input.style.display = 'none';
        document.body.append(input);
        let settled = false;
        const finish = (items: ImportItem[]) => {
          if (settled) return;
          settled = true;
          input.remove();
          resolve(items);
        };
        input.addEventListener('change', () =>
          finish(
            Array.from(input.files ?? []).map((file) =>
              file.webkitRelativePath ? { file, path: file.webkitRelativePath } : { file },
            ),
          ),
        );
        input.addEventListener('cancel', () => finish([]));
        input.click();
      });
    },
    download(name: string, blob: File | Blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
    },
    async preview(req: PreviewRequest): Promise<void> {
      idlePoke();
      await preview.open(req);
      term.focus();
    },
    async edit(req: EditRequest): Promise<EditResult> {
      idlePoke();
      const result = await notepad.open(req);
      term.focus();
      return result;
    },
    enterScreen(kind: ScreenKind): Promise<KeyStream> {
      idlePoke();
      if (!editor.isBusy) {
        // A screen should only open from a running command; paint a newline if not.
        writer.write('\n');
      }
      return Promise.resolve(Comlink.proxy(screens.enter(kind)));
    },
    setTitle(title: string) {
      document.title = title || 'XZvac';
    },
    async copyText(text: string): Promise<boolean> {
      return copyText(text);
    },
    clearLocalData() {
      try {
        const remove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('xzvac:') || k.startsWith('xzvac-'))) remove.push(k);
        }
        for (const k of remove) localStorage.removeItem(k);
      } catch {
        /* storage blocked */
      }
      try {
        const remove: string[] = [];
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith('xzvac')) remove.push(k);
        }
        for (const k of remove) sessionStorage.removeItem(k);
      } catch {
        /* storage blocked */
      }
    },
    async openPrompt(req: PromptOpenRequest): Promise<void> {
      idlePoke();
      try {
        const { openPromptDrawer } = await import('./ui/prompt-drawer');
        await openPromptDrawer(core.api as unknown as CoreApi, req);
      } catch (e) {
        editor.notice(`The Prompt Builder could not open: ${(e as Error)?.message ?? String(e)}`);
        throw e;
      }
    },
    setUploads(on: boolean) {
      setUploads(on);
    },
    async openTab(kind: ToolTabKind, request?: TabOpenRequest): Promise<TabOpenResult> {
      try {
        const w = await ensureWorkspace();
        return await w.open(kind, request);
      } catch (e) {
        return { ok: false, opened: false, title: '', error: `The tab could not be opened: ${(e as Error)?.message ?? String(e)}` };
      }
    },
    async runVerify(deep = false): Promise<VerifyReport> {
      idlePoke();
      return (await import('./boot/verify-client')).runVerify(deep);
    },
    async runChecks(): Promise<CheckResult[]> {
      idlePoke();
      return (await import('./boot/verify-client')).runChecks();
    },
    async runBios(req: BiosRequest): Promise<BiosResult> {
      idlePoke();
      let client: typeof import('./boot/verify-client');
      try {
        client = await import('./boot/verify-client');
      } catch (e) {
        return { ok: false, error: `The verify worker could not load: ${(e as Error)?.message ?? String(e)}` };
      }
      const host: VerifyHost = {
        biosRender(frame) {
          return renderBiosFrame(frame);
        },
        enterScreen(kind) {
          // The full-screen BIOS overlay pushes keys into the same ScreenBridge the
          // pager and nano use, so the worker reads them through a proxied KeyStream.
          idlePoke();
          return Promise.resolve(Comlink.proxy(screens.enter(kind)));
        },
        applySetting(key, value) {
          mainApi.applySetting(key, value);
        },
        async saveSetting(key, value) {
          await core.api.setSetting(key, value);
        },
        clientInfo: () => mainApi.clientInfo(),
        requestPersistence: () => mainApi.requestPersistence(),
        async importTextFile(accept: string) {
          const files = await mainApi.pickFiles({ multiple: false, accept });
          const file = files[0];
          if (!file) return null;
          if (file.size > 256 * 1024) throw new Error('That file is too large (limit 256 KB).');
          return await file.text();
        },
        exportTextFile(name: string, text: string, mime = 'application/json') {
          mainApi.download(name, new Blob([text], { type: mime }));
        },
        async wipeAll() {
          // Delete every file, checkpoint, setting and alias, then reload with a fresh vault.
          await core.api.wipeAll();
          setTimeout(() => location.reload(), 700);
        },
      };
      try {
        return await client.runBios(req, host);
      } finally {
        // Always take the overlay down, even when the worker failed mid-screen.
        void renderBiosFrame(null);
        screens.dismiss();
      }
    },
    applySetting(key: string, value: unknown) {
      switch (key) {
        case 'theme': {
          const theme = themeFor(value);
          handle.setTheme(theme);
          setHexTheme(theme.background ?? '#0c0c0c', theme.foreground ?? '#cccccc');
          break;
        }
        case 'font.size':
          if (typeof value === 'number' && Number.isFinite(value) && value >= 8 && value <= 40) {
            fontSize = value;
            handle.setFont(fontSize);
          }
          break;
        case 'prompt':
          if (value === 'cmd' || value === 'unix') {
            promptMode = value;
            // Before the first prompt exists (during boot) redraw() does nothing.
            editor.redraw();
          }
          break;
        case 'colors': {
          const c = value as { bg?: string; fg?: string };
          if (c && typeof c.bg === 'string' && typeof c.fg === 'string') {
            const base = themeFor('cmd');
            handle.setTheme({ ...base, background: c.bg, foreground: c.fg, cursor: c.fg });
            setHexTheme(c.bg, c.fg);
          }
          break;
        }
        default:
          break;
      }
    },
    async runEval(code: string, timeoutMs: number): Promise<string> {
      idlePoke();
      return evalWorker(code, timeoutMs);
    },
    async applyUpdate(): Promise<boolean> {
      return applySwUpdate();
    },
    notify(text: string) {
      editor.notice(text);
    },
    async requestPersistence(): Promise<boolean> {
      try {
        if (navigator.storage && typeof navigator.storage.persist === 'function') {
          return await navigator.storage.persist();
        }
      } catch {
        /* denied */
      }
      return false;
    },
    async clientInfo(): Promise<ClientInfo> {
      const ua = navigator.userAgent;
      const m = /Chrome\/(\d+(?:\.\d+)?)/.exec(ua);
      const nav = navigator as Navigator & { gpu?: unknown };
      return {
        chrome: m?.[1] ?? 'unknown',
        renderer: handle.renderer,
        platform: navigator.platform || 'unknown',
        appInstalled: matchMedia('(display-mode: standalone)').matches,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        webgpu: 'gpu' in nav && nav.gpu != null,
      };
    },
    async getPerf(): Promise<ClientPerf> {
      return {
        coldMs: readyColdMs,
        warmMs: readyWarmMs,
        longTasks: [...longTasks],
        memoryMB: lastMemoryMB,
      };
    },
    async measureMemory(): Promise<number | undefined> {
      const mb = await memoryMB();
      if (mb !== undefined) lastMemoryMB = mb;
      return mb;
    },
    async shareLink(name: string, file: File): Promise<string> {
      void name;
      const url = URL.createObjectURL(file);
      shareUrls.add(url);
      const ok = await copyText(url);
      if (!ok) {
        // Still return the link; the share command prints a note when copying fails.
        return url;
      }
      return url;
    },
    reload() {
      location.reload();
    },
    beep(hz = 880, ms = 120) {
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        beepCtx ??= new Ctor();
        const ctx = beepCtx;
        void ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = hz;
        gain.gain.value = 0.03;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + ms / 1000);
      } catch {
        /* audio blocked until a user gesture */
      }
    },
    setUnsaved(on: boolean) {
      unsavedJobs = on;
    },
    saveDraft(name: string, text: string) {
      try {
        localStorage.setItem(`xzvac:nano:${name}`, text);
      } catch {
        /* best effort */
      }
    },
    async getDraft(name: string): Promise<string | null> {
      try {
        return localStorage.getItem(`xzvac:nano:${name}`);
      } catch {
        return null;
      }
    },
    clearDraft(name: string) {
      try {
        localStorage.removeItem(`xzvac:nano:${name}`);
      } catch {
        /* ignore */
      }
    },
  };

  const shareUrls = new Set<string>();
  let beepCtx: AudioContext | undefined;
  window.addEventListener('pagehide', () => {
    for (const u of shareUrls) URL.revokeObjectURL(u);
    shareUrls.clear();
  });

  // ------------------------------------------------------------------ lock loss
  window.addEventListener('xz-lock-lost', () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      core.worker.terminate();
    } catch {
      /* already gone */
    }
    try {
      preview.close();
    } catch {
      /* ignore */
    }
    try {
      workspace?.shutdown();
    } catch {
      /* ignore */
    }
    void renderBiosFrame(null);
    const moved = document.getElementById('moved-screen') as HTMLElement;
    moved.textContent = 'XZvac moved to another tab.\n\nThis tab stopped so your files are never changed in two places. You can close it.';
    moved.hidden = false;
    splash.hide();
  });

  // ------------------------------------------------------------------- idle governor
  idlePoke = idleGovernor(() => {
    if (shuttingDown || editor.isBusy || screens.active || notepad.isOpen || previewOpen()) return;
    if (workspace && workspace.activeTab() !== 'cmd') return;
    void core.api.releaseIdle();
    void measureMemory();
  }, 30_000);

  function previewOpen(): boolean {
    return (document.getElementById('preview') as HTMLDialogElement).open;
  }

  // -------------------------------------------------------------------- boot core
  let report: BootReport;
  try {
    report = await core.api.boot(Comlink.proxy(mainApi));
  } catch (e) {
    stopSplashTimers();
    const msg = `XZvac could not start its core worker.\n\n${(e as Error)?.message ?? String(e)}\n\nTry reloading. If it keeps happening, your browser storage may be blocked.`;
    splash.showMessage(msg);
    showRecovery(`${msg}\n\nType "launch help" in this box for recovery steps.`, { fatal: true });
    return;
  }

  splashSettingOn = report.splash;
  autoVerifyOn = report.verifyAuto !== false;
  if (!splashSettingOn) document.body.classList.add('splash-off');
  if (!isolated) {
    report.warnings.push('Running without cross-origin isolation. Threads and the memory meter are unavailable; check reports details.');
  }
  void fontOk;

  await core.api.resize(term.cols, term.rows);
  handle.fit();
  await core.api.resize(term.cols, term.rows);

  // The banner and prompt are printed under the splash.
  writer.write(`XZvac [Version ${report.version}]\n`);
  if (report.recovered > 0) {
    writer.write(`Recovered ${report.recovered} file${report.recovered === 1 ? '' : 's'} from an interrupted session.\n`);
  }
  for (const w of report.warnings) writer.write(`${w}\n`);
  writer.write('\n');
  await writer.whenPainted();

  const readyAt = performance.now();
  if (cold) readyColdMs = Math.round(readyAt);
  else readyWarmMs = Math.round(readyAt);
  performance.mark('xz:ready');
  void perf0;

  bootFinished = true;
  if (!splashSettingOn) {
    // Splash turned off in settings: no intro to wait for.
    onSplashClosed();
  }
  // If the 5 second cap (or reduced-motion cap, or the isolation reload pass) already
  // closed the splash, start the prompt now. Otherwise the timer does it and calls enterPrompt().
  if (splashClosed) void enterPrompt();
}

function showLocked(splash: ReturnType<typeof createSplash>): void {
  splash.showMessage(LOCKED_MESSAGE);
}

function waitForY(): Promise<void> {
  return new Promise<void>((resolve) => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'y') {
        removeEventListener('keydown', onKey, true);
        resolve();
      }
    };
    addEventListener('keydown', onKey, true);
  });
}

void main().catch((e) => {
  fatalSplash = true;
  const text = `XZvac could not start.\n\n${(e as Error)?.message ?? String(e)}`;
  const msg = document.getElementById('splash-msg');
  const splashEl = document.getElementById('splash');
  if (msg && splashEl) {
    splashEl.hidden = false;
    splashEl.classList.remove('go', 'leaving');
    splashEl.querySelectorAll('#splash-stage, #splash-step').forEach((el) => ((el as HTMLElement).hidden = true));
    msg.hidden = false;
    msg.textContent = text;
  }
  reportFatal?.(text);
});
