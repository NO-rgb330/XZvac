# XZvac decisions and spec notes

This file records where the implementation had to choose, where it differs from the
build prompt, and what is not covered. Section numbers refer to
`XZvac_Build_Prompt (1).md` (v3); sections 26â€“27 win over earlier sections.

## Build, dependencies and budgets

- **Runtime dependencies** are now `@xterm/xterm` 6.0.0, `@xterm/addon-webgl` 0.19.0,
  `@xterm/addon-fit` 0.11.0 and `comlink` 4.4.2. `@mlc-ai/web-llm` and the local summary model
  worker were removed with the Summariser v2 upgrade (see that section); the CSP is
  `connect-src 'self'` and no request leaves the page for summaries or prompts.
- **Dev dependencies:** TypeScript 5.9.3, Vite 8.4.6, Vitest 5.1.2, `@playwright/test` 1.66.1
  and `@types/node` 26.6.12. `@types/node` is only for Node-side test/config typing (Playwright
  config, e2e helpers using `Buffer`/`node:fs`); `src/` does not use Node APIs.
- **Size budget (Â§4.5):** `scripts/size-budget.mjs` enforces 130 KB gzip for the main entry,
  40 KB for `core.worker`, 15 KB per lazy `cmd-*` chunk, 8 KB for `index.html` and 30 KB for the
  font file. Current build: main 126.5 KB, core worker 39.1 KB, largest lazy command chunk
  10.2 KB (`cmd-media-tab`), `index.html` 5.5 KB, font 22.1 KB â€” all pass, and `npm run size`
  exits 1 if any fails. An extra guard added with the verify worker caps `verify.worker-*.js` at
  20 KB gzip (currently 18.4 KB with the full-screen BIOS); it is not one of the Â§4.5 limits. To
  fit the core worker under 40 KB, commands other than the beginner built-ins are loaded with
  dynamic `import()` (`load: () => import(...)` in `src/shell/registry.ts`), which also satisfies
  the "beginner commands in the core worker" rule. Lazy chunks: `cmd-workspace` 4.5 KB gzip,
  `cmd-prompt-drawer` 9.8 KB (+1.9 KB CSS), `cmd-prompt-core` 10.0 KB plus shared engine chunks
  (`cmd-report` 5.2, `cmd-symbols` 5.5, `cmd-classify` 2.2, `cmd-hunks`, `cmd-diff`, ... each
  under 15 KB), `cmd-media-tab` 10.2 KB, `cmd-tabs-core` 2.0 KB, `cmd-verify-client` 1.6 KB,
  `cmd-recovery` 1.9 KB and `cmd-bios-screen` 1.0 KB; every one is within the 15 KB per-chunk
  limit. The CI workflow runs `npm run size` after the build.
- **Font:** the supplied IBM VGA face is shipped as WOFF (`public/fonts/IBM_VGA_8x16.woff`), not
  TTF/OTF; the 30 KB budget line is applied to that file. CSS uses `font-family: 'XZ VGA'` with
  `format("woff")`, and `loadVgaFont()` fetches `./fonts/IBM_VGA_8x16.woff` before the terminal
  is created. `public/fonts/LICENSE.txt` is kept beside it.
- **Vite config:** `base: './'`; `preview` also sends `Cross-Origin-Opener-Policy: same-origin`
  and `Cross-Origin-Embedder-Policy: require-corp` (like `server`) so local preview is isolated
  before the service worker is in control. Static splash art is inlined at build time via the
  `virtual:skull-art` plugin, registered in both the app build and `worker.plugins` because
  worker builds do not inherit app plugins.
- **GitHub Pages:** the project is committed to `NO-rgb330/XZvac` (branch `main`, initial commit
  `456ef26`). The repository existed and was public and empty; Pages was not configured, so it was
  enabled through the API with `build_type=workflow` ("GitHub Actions" as the source).
  `.github/workflows/deploy.yml` then ran on the push: build job (Node 22, `npm ci`, `npm test`,
  `npm run build`, `npm run size`, upload artifact) and deploy job both passed. Live URL:
  <https://no-rgb330.github.io/XZvac/>. A real Chrome visit confirmed `crossOriginIsolated: true`,
  the service worker controlling at `/XZvac/sw.js`, the banner and prompt rendering, no page
  errors, and `version` printing the commit build hash. GitHub Pages serves the first load without
  COOP/COEP; the service worker adds them and the page reloads once, as designed.
  Git identity for the commit is repository-local (`Rundstedt
  <223081757+NO-rgb330@users.noreply.github.com>`); global git config was not changed. The
  workspace's `AGENTS.md` is a local coding-agent instruction file and is listed in `.gitignore`,
  so it is not published.

## Worker and protocol decisions

- The main thread checks required APIs, ensures isolation (registering the merged service
  worker and reloading once if headers are not yet present), loads the font, boots the core
  worker and takes the single-writer Web Lock `xzvac-writer`.
- **Screens** (`nano`, `more`/pager, `matrix`, BIOS POST/setup, `tour`) run inside the core
  worker and pull keys through `ScreenBridge`: `enterScreen(kind)` returns a Comlink-proxied
  `KeyStream` (`next()`, `fits()`, `close()`), the main thread pushes raw xterm data to
  `screens.push(data)` while a screen is active, and a window `keydown` listener calls
  `preventDefault()` for Ctrl+O/F/K/U/X and F6 while any screen is active (Chrome keeps
  Ctrl+W/N/T). The main thread never interprets file I/O or command logic.
- **`MainApi` additions** beyond the sketch in the spec: `pickFiles({multiple, accept?})`,
  `pickFolder`, `preview(request)` with optional `siblings`/`index` for gallery navigation,
  `edit` with `untitled` and returning the final `name`, `enterScreen`, `setUploads`,
  `openTab(kind)` (see the UI section below), `applySetting`, `runEval`, `notify`,
  `measureMemory`, `getDraft`/`saveDraft`/`clearDraft` (localStorage keys `xzvac:nano:<name>`),
  `setUnsaved`, `shareLink`, `applyUpdate`, `reload`.
- **`which` command:** listed in Â§14.3. It reports `built in (core worker)` or
  `lazy chunk (cmd-*.js)` using a `builtin` marker on loaders created by `statik()`; aliases
  come from the registry. `ver` is an alias of `version`; `log --commits` was added to the
  `log` flag spec so it is not rejected by flag parsing.
- **Raw command text:** `rawTokens` deliberately holds unquoted words (so `echo "hi there"`
  prints `hi there`). For commands that need the exact typed source, `Ctx.rawLine` carries the
  original text after the command word (quotes and spacing kept). `eval`, `trace <command>` and
  `download` use raw text appropriately; `eval` needed this so `fetch("https://â€¦")` keeps its
  quotes.
- **`eval` worker path:** shipped as `public/eval-worker.js` (not `eval.worker.js` in a `src/`
  worker bundle) because it must be a plain script that the service worker can serve with its
  own CSP header: `default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'`.
  The page creates a fresh worker per run and terminates it after 5 s. The worker awaits a
  returned thenable before serialising, so `fetch(...).then(...).catch(...)` shows its settled
  value (normally the CSP-blocked rejection) instead of `{}`.

## UI shell, tabs, fonts and splash (later owner requirements)

These supersede parts of the original spec: the window chrome, the old skull reveal, the
Consolas option and the non-tabbed layout are gone.

- **Full-tab workspace:** `#win` fills the viewport. The white title bar with minimise, maximise
  and close buttons, the taskbar, the windowed/minimised modes and the close screen are removed.
  A single 38 px tab strip (`#tabbar`) holds the tabs; everything else belongs to the active tab.
  `[uploads on]` is a small badge at the right end of the tab strip. `setTitle(title)` now sets
  `document.title`.
- **Tab strip rules:** the **Command Prompt** tab is always present and has no close button;
  closing the command line tab is ignored. Added tabs come from the `+` dropdown (Notepad, Media
  player, Summariser) or from `launch newtab <name>`. There is one tab per tool: choosing an
  already-open tool switches to it instead of duplicating it. Closing an active tab activates
  its neighbour; closing a background tab returns focus to the command line. The dropdown closes
  on Escape or an outside click. `#tab-add-wrap` carries `margin-left: 18px`, so the `+` button
  sits clearly apart from the Command Prompt tab instead of being cramped against it (the e2e
  suite asserts a gap of at least 12 px).
- **Lazy chunks and size:** the tab code is split out of the main bundle to stay inside the
  130 KB entry budget and the 40 KB core-worker budget: `src/ui/workspace.ts` is loaded on first
  need as `assets/cmd-workspace-*.js` (4.0 KB gzip), the custom Media player lives in its own
  lazily imported `src/ui/media-tab.ts` (`assets/cmd-media-tab-*.js`, 10.2 KB gzip, plus a
  1.6 KB gzip `media-tab-*.css` file), and `src/shell/tabs-core.ts` is loaded by the core worker
  only when a tab calls it as `assets/cmd-tabs-core-*.js` (3.1 KB gzip). All are checked by the
  15 KB lazy-chunk budget. `core.worker.ts` holds only one-line wrappers that dynamically import
  `tabs-core`. Tab controllers share a small `ToolController` interface (`src/ui/tool.ts`:
  `kind`, `title`, `onShow`, `onHide`, `requestClose`, `focus`, `shutdown`); `workspace.ts` only
  dynamically imports `media-tab` when the Media player tab is first opened, so the command tab
  and Notepad/Summariser never pay for it.
- **Protocol additions:** `CoreApi.tabListText` / `tabReadText` / `tabWriteText` (Notepad),
  `tabListMedia` / `tabOpenMedia` (Media player), `tabSummary` / `tabCommit` (Summariser), and
  `MainApi.openTab(kind)` for `launch`. Types live in `src/shell/protocol.ts`.
- **Notepad tab (v1.0.2 IDE):** lists text-like files under `/home/user` (extension or MIME;
  capped at 500), edits files up to 64 MB (the old 2 MB read-only / 8 MB limits are gone; see
  the v1.0.2 section below), and saves through `replaceContent` (existing file) or `writeNewFile`
  (new file in `C:\home\user`). New names are validated and an existing name is refused with a
  message instead of overwriting. Discarding unsaved edits, reloading and closing a dirty tab
  use the browser confirm dialog. The old `notepad` command still uses the modal overlay and
  keeps its own 2 MB read-only behaviour.
- **Media player tab - custom player:** replaces the earlier native-controls view with a custom,
  performance-minded player in `src/ui/media-tab.ts` + `src/ui/media-player.css`. All blobs still
  come through `tabOpenMedia`, become `blob:` URLs and are revoked when replaced or closed.
  - **Library:** `tabListMedia` files (extension or MIME is audio, video or image), with All /
    Audio / Video / Images filters, a count, a Refresh button and per-file `+` (add to queue).
    `Play list` replaces the queue with the visible files and plays from the first; `Add list`
    appends them; `Shuffle` shuffles the visible files into the queue.
  - **Queue:** ordered list with play, move up / move down, remove, Clear and Save as playlist.
    Duplicate paths are ignored. Removing the current item moves to the nearest remaining item and
    keeps playing only if it was playing; the queue survives switching tabs but is cleared when
    the tab is closed. Removing files from the vault (Refresh) drops missing queue entries.
  - **One stage, one decoder:** a single `<video>` serves both audio and video (audio is shown as
    a 1px hidden element plus an AUDIO card), and one `<img>` serves images. Selecting an item
    bumps a request sequence number so a slow earlier `tabOpenMedia` reply can never overwrite a
    newer choice; only the current object URL is kept.
  - **Transport:** Prev / Play-Pause / Next / Stop, a seek bar (0-1000) with `m:ss / m:ss`
    time, and auto-advance when a track ends. Prev / Next wrap around the queue. Keyboard
    shortcuts (Space, Left / Right, Up / Down for volume, M, L, S, F) work when focus is not in a
    text field and yield when a button itself handles Space.
  - **Loop, shuffle, A-B:** loop cycles `off -> all -> one`; shuffle changes automatic next /
    slideshow advance; A-B loop stores two timestamps, rejects B <= A, rewinds when playback
    reaches B and is cleared on every new selection.
  - **Speed:** cycles 0.25x, 0.5x, 0.75x, 1x, 1.25x, 1.5x, 2x through `video.playbackRate`.
  - **Volume up to 300%:** a `MediaElementAudioSourceNode -> GainNode -> destination` graph is
    created lazily on first play and reused; the element stays at 100% and the gain node applies
    0-3.0. Mute sets gain to 0. If Web Audio is unavailable the element volume is used (capped at
    100%) and the label still reports the requested level. `Mute` and the volume slider are
    persisted.
  - **Visual controls:** fullscreen on the stage for video and images, picture-in-picture for
    video (button disabled when the API is missing), and for images: zoom in / out (25%-800%),
    rotate left / right, fit on / off (actual pixel size when off, removing the max-width /
    max-height cap) and a slideshow with play / pause and a 1, 2, 3, 5 or 10 s interval that
    honours loop and shuffle.
  - **Set maker:** an overlay (not a browser prompt) builds `playlist` (audio + video), `images`
    and `videos` sets with a name and checkboxes limited to eligible files. It validates a name
    (1-48 control-free characters after whitespace collapsing) and at least one selected file,
    writes to `localStorage` only after verifying the write succeeds, and restores the previous
    list if storage is full or blocked. Sets can be played (missing library files are skipped
    with a note; an image set starts its slideshow), edited, or deleted after confirmation.
    "Save as playlist" opens the same maker pre-filled with the eligible queue files.
    Preferences and sets use `localStorage` keys `xzvac:media:prefs` and `xzvac:media:sets`, so
    the existing `reset` behaviour that removes `xzvac:` keys clears them too.
  - **Performance and lifecycle:** lists render with `DocumentFragment` and `textContent` only,
    clicks use event delegation on the library / queue / sets containers, the seek bar and time
    are updated at most once per animation frame from `timeupdate`, and the static panel is
    parsed from one trusted template string. Hiding the tab pauses the video, stops the slideshow
    timer and keeps the current item; `shutdown` cancels timers / rAF, revokes the URL, clears
    the `<video>` source and suspends the AudioContext. Supported formats are whatever Chrome
    can decode; playback errors are shown in the status line.
- **Summariser tab:** calls `tabSummary`, which runs the same `computeSummary` as `summary`
  (loaded lazily), renders the rule-based file table, walkthrough, possible issues and suggested
  message as plain pre text, and lists the last 20 checkpoints. Saving calls `tabCommit` (message
  trimmed, 1-200 characters, `vfs.saveSnapshot`), refreshes and lists the new checkpoint. It
  never calls the local model; it is the rule-based path only.
- **`launch` command:** `launch newtab notepad | media player | summariser` (also `media`,
  `media-player`, `player`, `summary`, `summarizer`, `editor`; `tab` / `new-tab` are accepted in
  place of `newtab`). Unknown tools, a missing name or a missing keyword get explanatory errors
  and exit code 1. It is a beginner Terminal command, loaded as a lazy `cmd-launch` chunk. Its
  success line is printed on the command tab ("Opened ... in a new tab." or "Switched to the ...
  tab.").
- **Font - IBM VGA everywhere:** `index.html` declares only `@font-face "XZ VGA"` and sets
  `--vga:"XZ VGA"` with no other family; every CSS rule (tab strip, menus, tool tabs, inputs,
  buttons, overlays, preview dialog, notepad overlay, splash step/message) uses it at 16 px,
  with square corners, 1 px borders and hard offset shadows. Xterm's `fontFamily` is `"XZ VGA"`;
  `VGA_FAMILY` is no longer a fallback stack, and a `body .xterm, body .xterm *` rule overrides
  xterm's own `font-family: monospace` so even its hidden helper nodes use IBM VGA. A glyph
  check against the WOFF confirmed every non-ASCII character the app uses has a real glyph there:
  box drawing `â”€ â”‚ â”Œ â” â”” â”˜ â”œ â”¤ â”¬ â”´ â”¼`, arrows `â–º â—„ â† â†’ â†‘ â†“`, `Â· â€” â€¦ Ã— â€¢`, the CP437 Latin-1
  glyphs `Â° Âº Âª`, full block `â–ˆ`, shades `â–‘ â–’ â–“`, and double-line box characters
  `â•” â•— â•š â• â• â•‘`. `bench image` no longer draws text on its synthetic sources. The `font.family`
  setting, `font consolas`, the BIOS "Font Family" item and the overlay's Consolas toggle are
  removed; `font <size|+n|-n>` only changes text size. `font vga` reports that the font is fixed;
  `font consolas` explains there is no other font.
- **New skull art:** `public/art/skull.txt` is the 16-row, 25-column skull from the supplied
  reference screenshot (`skull11.txt`), transcribed glyph by glyph and checked against the
  project's IBM VGA WOFF by template matching. The screenshot's block cursor hid one cell in
  row 6; it is rendered as `$` so the shading run stays intact. The art includes the CP437
  glyphs `Âª Âº Â° â€¢`. `vite.config.ts` now inlines the art as plain monochrome text (the old
  coloured spans and compact fallback are gone); `src/boot/splash.ts` paints the art and two
  glitch copies.
- **Splash animation (finite, capped at 5 s):** CSS keyframes driven by a `.go` class added in
  `createSplash()` so every timing shares one start point: `skull-in` (one 0.8 s clip-path wipe
  from the top, brightness flicker and tiny horizontal jitter, no blur, `both`), two glitch
  copies (`#splash-g1` / `#splash-g2`, red/cyan `steps(1,end)` 2.2 s, delay 0.55 s, **2
  iterations**, clipped slices at 2-6% and 63-66% of each cycle -> last burst ends at 4.95 s),
  a hard-edged scan band (`steps(24)` 2.2 s, delay 0.45 s, **2 iterations** -> ends at 4.85 s)
  and a scanline overlay. Nothing uses `infinite`; the `.leaving` state also sets
  `animation: none` on every splash layer so no animation can outlive the intro.
- **Logo - ANSI Shadow wordmark:** `#splash-word` holds "XZvac" as block art in FIGlet's ANSI
  Shadow style (41 columns x 6 rows, built from `â–ˆ` plus `â•” â• â•— â•‘ â•š â•`, embedded statically in
  `index.html`). It sits completely underneath the skull (stage top 16.55em, height 3.36em,
  centred with `translateX(-50%)`), so it is never blocked or covered. It uses the same
  `#c9c9c9` colour as the skull and two hard same-colour text-shadows (0.07em right and down)
  that close hairline seams between adjacent block cells; there is no blur or soft glow. The
  `word-in` animation fades opacity 0 -> 1 over 1.5 s after a 2 s delay
  (`WORD_DELAY_MS = 2000`, `WORD_FADE_MS = 1500`; the CSS values are identical).
- **5 second hard cap:** `SPLASH_TOTAL_MS = 5000`. `main.ts` arms one timer at startup, before
  waiting for the service worker or the core worker; when it fires, `onSplashClosed()` hides the
  splash, marks `splashDone` and stops the step timer. If boot has already printed the banner it
  starts the prompt immediately; if boot is still running, the splash still closes at 5 s and
  `enterPrompt()` runs the moment boot finishes, so a slow boot can never keep the looping
  visuals on screen. On the one-time reload that `ensureIsolated()` triggers so the service
  worker can add COOP/COEP headers, main sees the `xz-reloaded` sessionStorage flag from the
  first pass, adds `splash-off` immediately and arms the timer at 0 ms: the intro is not played
  a second time, so a slow first service-worker install plus reload can never look like a
  looping splash (the first pass still caps its animation at 5 s). The stage step line
  ("Starting XZvac and loading your files...") is shown
  after `SPLASH_STEP_MS = 4200`, just before the cap. Keys typed during the splash are buffered
  and replayed into the prompt. While the "already open in another tab" message is waiting for
  `Y` the timer is paused; it is replaced by an immediate splash close after takeover. Error
  messages (missing API, failed boot, failed takeover) cancel the timer so they stay on screen.
  With `prefers-reduced-motion: reduce` animations are disabled, the final state is shown
  immediately and the cap is 800 ms. The stage reserves the logo height
  (`margin-bottom: 3.91em`) and scales with `clamp(11px, 4.4vmin, 54px)` so the whole
  composition (19.91em: 16em skull + 0.55em gap + 3.36em logo) fits common viewport heights.

## Independent verify worker, BIOS and recovery box (later owner requirements)

- **A separate, tiny verify worker:** `src/workers/verify.worker.ts` is its own module worker
  (`assets/verify.worker-*.js`, 16.1 KB gzip, capped at 20 KB by `size-budget.mjs`). It shares no
  code or state with the core worker and is owned by the page through `src/boot/verify-client.ts`
  (a lazy chunk, 1.6 KB gzip). Comlink calls have timeouts; a timed-out or crashed worker is
  terminated and lazily restarted on the next call. Three entry points: `verify` (full report),
  `runChecks` (the classic browser checks) and `runBios` (POST/setup screens with a page host).
- **What `verify` checks, in three groups:**
  - *Works*: the standard checks from `src/bios/checks.ts` (CPU, memory, OPFS, IndexedDB
    read/write sentinel, quota, persistence, isolation/SharedArrayBuffer, codecs, 1 MB sync write
    test, monotonic clock, entropy, SHA-256 test vector, journal, backup) plus a "Verify worker"
    item proving the report comes from the separate worker. They run in the verify worker, not
    in core.
  - *Fetched*: the worker resolves the app folder URL passed by the page, fetches `sw.js` (the
    service worker now precaches `sw.js` itself, so this works offline) and parses its
    `PRECACHE` list and `VERSION`. Each listed file is looked up in the active `xzvac-<version>`
    Cache Storage cache; misses are fetched fresh (6 at a time, 5 s timeout) and put into the
    active cache when it matches, so the check can self-heal. It reports in-cache / fresh /
    missing counts, whether the page is controlled and whether the expected cache is active, and
    it fails when `sw.js` or the page's resources report a failure. The page supplies a
    `performance.getEntriesByType('resource')` summary (same-origin assets with
    `responseStatus >= 400` count as failures), since a worker cannot read the page's timeline.
  - *Filesystem data*: the worker opens IndexedDB read-only without creating it (`databases()`
    first, and an upgrade attempt is aborted), reading `inodes`, `meta`, `settings`, `snapshots`
    and any other stores. It walks the tree from `root` to find invalid records, bad parent
    links and unreachable nodes; matches every file's `blobId` and recorded size against the real
    files under `xzvac/blobs/xx/<id>` in OPFS; verifies every checkpoint's blob references;
    counts orphan blobs (warning); parses `xzvac/journal/journal.log` and checks each record's
    CRC32 and JSON (a bad tail is a warning, not a hard failure, because it can be a torn write);
    and hashes blobs that carry a recorded `contentHash` (`hash <file>`) and compares them.
    Missing blobs, size mismatches, damaged index/checkpoints or hash mismatches are `fail`;
    missing database, orphans, journal notes and absent hashes are `warn`. It never writes to
    IndexedDB, OPFS or the app cache except the self-heal cache put above, and never repairs.
- **`verify` command:** a lazy `cmd-verify` chunk (0.5 KB gzip) calling `MainApi.runVerify()`,
  printing the grouped report, saving `/system/logs/verify.json` (and `--out <file>`) and exiting
  1 when there is a failure. `check` keeps its old output and flags but runs its checks through
  `MainApi.runChecks()` in the verify worker; `src/commands/check.ts` keeps the report/JSON
  helpers. `src/shell/verify-format.ts` holds the shared types, `summarize`, `postLine`,
  `formatCheckLines`, `formatVerifyItems`, `formatVerifyReport` and the worker API types (the
  core bundle only pays for the tiny formatting helpers in its lazy `cmd-check`/`cmd-bios`/
  `cmd-verify` chunks).
- **Background self-check:** 4.5 s after the prompt starts, `main.ts` asks the verify worker for
  one full report. Only hard failures (`counts.fail > 0`) or a worker that cannot run open the
  recovery box; warnings never interrupt. It runs once, is skipped when shutting down or when a
  recovery box is already open, and a database that does not exist yet is a warning ("not created
  yet"), so it is safe during a reset. Concurrent writes can at worst produce an orphan-blob
  warning (blobs are written before metadata is flushed), never a false hard failure.
- **BIOS moved into the verify worker:** POST, the setup utility and the checks now execute in
  `verify.worker` (`src/bios/post.ts`, `setup.ts`, `checks.ts`, `run.ts`); the core worker keeps
  only a thin `bios` command that validates flags, calls `MainApi.runBios(request)`, prints the
  returned quick/fallback text, saves `C:\system\logs\bios.log` from the returned results and
  runs a returned `runAfter` (`fsck`/`backup`) through `ctx.run`. The page forwards terminal
  writes and `enterScreen('bios')` through a small Comlink host, applies appearance changes via
  `applySetting`, and persists settings through a new `CoreApi.setSetting` so the core VFS stays
  the single writer. The worker reads its own storage view (quota estimate, inode counts,
  journal pending, persisted flag) and reads settings from IndexedDB. The window size is asked
  from the page (`term.cols/rows`) so font shrinking still works. The `Advanced` tab now lists a
  "Verify worker" row instead of the core's I/O pool internals.
- **Reliability fixes that came with the move:** quitting at the POST prompt (`q`/Esc) now writes
  the alternate-screen leave sequence (previously it could leave the terminal on the alt screen);
  setup saves on the Exit tab and the confirm dialog are wrapped so a storage error shows a status
  line instead of rejecting; a dead verify worker closes any BIOS key stream (`ScreenBridge.dismiss`)
  and the client returns `{ ok: false, error }` which the command reports as a `CliError`;
  `bios --quick` and `check` show a clear message if the worker cannot start.
- **Recovery box (`src/ui/recovery.ts`, lazy `cmd-recovery`, 1.9 KB gzip + inline CSS):** a
  centred, VGA-only, flat 1px-bordered dialog over a dim overlay (z-index 95, injected styles so
  `index.html` stays at 5.5 KB). It accepts exactly one command, `launch help` (trimmed,
  whitespace-collapsed, case-insensitive). Anything else â€” including `help`, `launch newtab ...`
  or any normal command â€” is refused with "not accepted here" and never reaches the terminal;
  every keystroke is trapped in the box (capture-phase window guard plus focusin redirection and
  a keydown stop on the box) so xterm, the splash buffer and window shortcuts never see it.
  `launch help` calls the verify worker for a fresh self-check and shows a summary (failures and
  up to 8 warnings), "no hard failures" when clean, and what to try: Reload, `backup` then
  `verify` from the prompt, don't clear site data, allow storage. Reload and (for non-fatal
  errors) Close buttons appear after help; Esc closes only a non-fatal box. `launch help` can be
  run again to re-run the check. The box is shown for: missing browser features (fatal), lock
  takeover failure (fatal), core boot failure (fatal), the core worker's `error`/`messageerror`
  events (fatal before boot, otherwise dismissible), a lost connection when submitting a command,
  uncaught window `error` events (ignoring resource errors, ResizeObserver loops and AbortError),
  unhandled promise rejections, failures or errors of the background self-check, and fatal
  errors thrown out of `main()` (via `reportFatal`). `main.ts` only adds a small lazy loader; the
  dialog module and its CSS are not in the startup bundle.
- **`launch help` is refused in the command prompt:** `parseLaunch` rejects `launch help`,
  `launch HELP`, `launch newtab help` and `launch tab help` with
  "'launch help' is not a command prompt command. It is only accepted in the recovery box when
  XZvac reports an error." Other unknown tabs keep the old messages. It opens no tab, prints no
  help and is unit-tested as well as e2e-tested.

## Summariser v2 (deterministic diff engine, no model)

Implements `XZvac_Summariser_Upgrade.md`. Everything is TypeScript under the Vite build, 100% AI-free:
no local model, no inference, no network, no new dependencies.

- **Model removed:** deleted `src/workers/llm.worker.ts`, `src/commands/llm-client.ts` and
  `src/commands/advanced/model.ts`; removed the `model` command, the `summary.model` setting, the
  `@mlc-ai/web-llm` dependency (package.json + lockfile), the model branches of `summary`/`commit`
  and the `bench summary` benchmark, and the Vite `llm-*` chunk rules / precache filters. The CSP
  is now `connect-src 'self'` with `script-src 'self'` (no `wasm-unsafe-eval`, no Hugging Face
  hosts). `mount` reports the prompt engine instead of a model setting. Once, on idle, the core
  worker looks for Cache Storage keys matching `webllm|mlc|transformers|huggingface`, sets
  `model.cleanupAsked` and asks `An old summary model is still stored in this browser's cache...
  Delete? (y/N)`; deleting removes those caches. `grep` of `dist/` finds no `huggingface`,
  `webllm` or `@mlc-ai`.
- **Engine (`src/engine/`, pure, no DOM):**
  - `normalize.ts` (`readText` keeps EOL/BOM/final-newline facts; `invisibleChanges`),
    `myers.ts` (linear-space middle-snake Myers marking changed lines only, `approximate` flag
    when it gives up), `patience.ts` (unique-line anchors, longest increasing order), `diff.ts`
    (`diffOps` on interned line IDs), `hunks.ts` (`coalesce` merges touching ranges; `toUnified`
    emits git-compatible `@@` headers, `\ No newline at end of file` and same-text terminator
    changes as `-`/`+`; `markTerminator` marks a final-newline-only change; `unifiedFromHunks`),
    `intraline.ts` (best pairing within 8 forward lines, pairs never cross, multiset Dice
    similarity, token spans), `moved.ts` (moved blocks of 3+ lines), `secrets.ts`
    (private keys, GitHub tokens, AWS keys, sk- keys, JWTs, password/secret assignments;
    `redact` keeps line counts), `highlight.ts` (lexes the raw line, then escapes piece by piece;
    the only function that produces HTML from user text), `mask.ts` (state machine that blanks
    strings, single/double/triple quotes, template literals with `${}` nesting, regex literals
    after operator/keyword positions, `//`, `#` (Python/shell/YAML/TOML/Ruby), `/* */` and
    `<!-- -->` while keeping length and newlines; reports unterminated strings/comments),
    `symbols.ts` (language detection; heuristic symbol tables for JS/TS, Python, Rust, Go, C/C++,
    CSS, HTML, Markdown heading paths, JSON key paths; chain, signature, exported, refs =
    whole-file text matches; `compareSymbols` for added/removed/renamed (> 0.8 body similarity)/
    signature/body changes; `dependencyChange` for package.json; `formattingOnly`, `commentsOnly`,
    `importsOnly`; `findImpacted` with a 20-per-symbol cap), `classify.ts` (weighted evidence
    for docs/test/style/chore/feat/fix/refactor, never guesses `perf`; confidence from the gap to
    second place; Conventional Commit subject â‰¤ 72 chars, fact bullets and a breaking-change
    note when an exported symbol was removed), `issues.ts` (15 rules: marker, debug, empty-catch,
    loose-eq, any, ts-ignore, inner-html, eval, merge, brackets, long-fn, deep-nest, secret,
    no-test, dup; `prompt.rules.off` comma list disables rules), `assemble.ts` (11 presets with
    patch-asking objectives for refactor/tests, token budgets 4k/8k/32k/128k/unlimited, the
    eleven ordered sections, fence longer than any backtick run, priority packing that names what
    was left out, diff trimming: context â†’ 1 line, then most-changed hunks first with named
    omissions, per-section secret redaction), `patch.ts` (fence/plain diff extraction, per-file
    parsing, workspace-relative path validation rejecting absolute paths, `..`, control chars,
    forbidden name characters and trailing dot/space; `applyPatch` accepts a moved hunk only when
    its context matches in exactly one place; renames refused; `planReplyPatches` all-or-nothing)
    and `report.ts` (`computeFileReport` with hunks/scopes, symbols, symbol changes, impact,
    issues, facts, risk 0-100, timings; `refreshWorkspaceIssues`).
  - **Earlier bugs fixed (section 2.1):** touching hunks are merged by `coalesce` (verified with
    `git apply` on random patches), the 2,000 Ã— 2,000 LCS fallback is gone so two edits in a
    3,000-line file report `+2 -2`, and EOL/BOM/final-newline-only changes are reported as
    invisible changes instead of "renamed".
  - **Workers/commands:** `src/shell/prompt-core.ts` (lazy chunk inside the core worker) exposes
    `promptData`, `promptBuild`, `replyPreview`, `replyApply`, `tabSummary` and `compareSnapshots`.
    New CoreApi methods: `promptData`, `promptBuild`, `replyPreview`, `replyApply`, `getSetting`,
    `wipeAll`; `tabSummary(baseId?)` compares any checkpoint with the working tree. `summary`
    (workspace table with symbol facts/issues/suggested commit, `summary <file>` coloured
    unified diff, `summary <a> <b>` compare checkpoints), `commit` (rule suggestion, accept or
    type a message, `-y` accepts), `prompt [file] [--copy] [--preset â€¦] [--tokens â€¦] [--base â€¦]
    [--context 1|3|5|10|full] [--out file] [--no-redact]` (opens the drawer, or writes/copies
    the Markdown), `apply <reply.txt>` (plan, confirm, checkpoint first, all or nothing) and
    `bench diff`. `diff` (two files) now uses the engine too.
  - **Summariser tab:** footer adds `#sm-base` (Last checkpoint or any of the last 20 checkpoints)
    and `#sm-prompt` (Prompt Builder). The Notepad tab's current buffer (path, text, cursor line)
    is captured when the drawer opens; with no Notepad document the drawer compares all saved
    files, and an untitled buffer with text is treated as `untitled.txt`.
- **Context Prompt Builder drawer (`src/ui/prompt-drawer.ts` + `prompt-drawer.css`,
  `prompt-diff-view.ts`; lazy chunk):** a native `<dialog>` (`showModal`, focus trapped, focus
  returned to the opener). Layout: header (file, commit type/confidence, close), toolbar (preset
  select incl. saved custom presets, custom objective input + Save preset, context lines,
  Symbols / Tokens / Full file checkboxes, compare base select, target buffer/saved select, view
  buttons Split / Diff / Prompt, narrow-screen Diff/Prompt tabs under 900 px, token budget, wrap),
  stats bar (+added -removed, hunks, churn, changed symbols, about N tokens Â· M chars), banner,
  secret bar, three columns (file rail with include checkboxes and risk, diff, editable prompt),
  collapsible Apply patch panel, and footer (status `aria-live`, Reset edits, Apply patch,
  Download .md, Copy prompt). The diff pane renders hunk headers and rows with line gutters, text
  signs/labels for added/removed (not colour alone), lexed highlighting and token marks; equal
  runs over 24 lines collapse behind a button; diffs over 2,500 rows are virtualised (fixed 19 px
  rows, window redrawn on scroll). Hunk navigation with F7/Shift+F7, file navigation Alt+J/K,
  views Alt+1/2/3, wrap Alt+W, `?` shortcut list, Ctrl+Enter copy, Ctrl+S download. Views, preset,
  context, toggles and custom objective/presets are remembered via `prompt.*` settings. Edits to
  the prompt are never overwritten silently: changing an option while edited shows
  `Options changed. [Regenerate and lose edits] [Keep my text]`; Reset edits restores the
  generated text. Secrets found by the engine are redacted by default with what/where listed;
  `Show without redaction` is an explicit click and in that state Copy/Download need a second
  click each time. Apply patch: paste a reply, Preview shows per-file results and swaps the diff
  pane for a patch preview with Back; Apply needs a second confirming click, calls `replyApply`
  (checkpoint first), reports the checkpoint and refreshes the change set. Esc with unsaved
  prompt edits asks first; a second Esc closes. Prefs: `prompt.preset`, `prompt.tokens`,
  `prompt.context`, `prompt.view`, `prompt.symbols`, `prompt.includeTokens`, `prompt.full`,
  `prompt.wrap`, `prompt.customObjective`, `prompt.customPresets`. Per the workspace VGA-only
  rule, the drawer uses IBM VGA, flat colours and square 1 px edges instead of the spec's sample
  monospace palette's rounded marks; no font is downloaded. Copy uses
  `navigator.clipboard.writeText`; on refusal it selects the text and says to press Ctrl+C.
  Download name: `prompt-<file>-<yyyymmdd-hhmm>.md`.
- **Measured budgets (section 4):** `bench diff --count 25` in the core worker, Chrome 159
  headless on the build machine (16 logical cores), 2026-12-29 12:26 UTC: 500 lines/10 edits
  median 4.63 ms (worst 6.60); 2,000 lines/50 edits median 25.87 ms (worst 28.03); 2,000 lines
  fully rewritten median 49.76 ms (worst 63.11, approximate fallback); symbol map 2,000 lines
  median 3.14 ms (worst 4.51). These are within the section 4 targets, but they were **not**
  measured on the N250 target laptop; the drawer's 100 ms first paint / 50 ms toggle / 16 ms
  typing / 25 MB memory budgets were not instrumented and are not claimed. Startup: the engine is
  not in the main entry or the core worker's initial chunk (engine + prompt-core are loaded on
  demand); the main entry grew only by the small `openPrompt` / `copyText` / BIOS hooks plus
  alias-aware execution and reset helpers (126.5 KB vs 126.0 KB before this upgrade, still
  under 130 KB; the core worker went 38.2 -> 39.1 KB with the new API methods and alias/disable
  checks).
- **Acceptance checks:** exported patches are checked with `git apply` in unit tests (random
  pairs subset) and round-trip through `applyPatch` for 400 random pairs; drawer/table/prompt
  line numbers come from the same ops; CRLF/BOM/final-newline changes show one invisible note;
  the 3,000-line two-edit case reports `+2 -2` in unit and e2e tests; the drawer test records
  every request and expects no non-local URL; hostile HTML/backtick files stay text inside a
  longer fence; manual prompt edits survive toggles unless Regenerate is chosen; secrets are
  redacted by default; failed patches leave files and checkpoints untouched.

## Full-screen BIOS v2 (aliases, commands, wipe)

- **Full-screen takeover in the page:** `src/ui/bios-screen.ts` (+ `bios-screen.css`, lazy chunk
  1.0 KB gzip) is a `position:fixed; inset:0; z-index:85` overlay that covers the tab strip and
  terminal. The verify worker builds frames with `src/bios/canvas.ts` (80Ã—25 cells, 16-colour VGA
  palette indices, merged into coloured runs per row, 1 px/box-drawing characters included in
  IBM VGA) and sends `BiosFrame` objects through `VerifyHost.biosRender`. The overlay sizes the
  font to `min(innerWidth/40, innerHeight/25)` so the grid fills the viewport; the teletext-style
  frame background fills any letterbox. Every keydown is captured at window level, mapped to the
  key strings the worker expects (arrows, Enter, Esc, Tab, Backspace, Delete, F1/F2/F5/F9/F10,
  Ctrl+letter) and pushed into the same `ScreenBridge` the pager/nano use, so the worker reads
  them through the existing proxied `KeyStream`; the overlay takes the switch from xterm entirely.
  `biosRender(null)` hides it; main also hides it in `runBios`'s `finally` and on lock loss, and
  dismisses the screen on error. The old ANSI POST/setup renderer and `src/bios/screen.ts` are
  deleted.
- **Instant open:** `bios` goes straight to the setup screen (no POST gate). `bios --quick` still
  prints the POST text and writes `bios.log`; `bios --setup` is accepted as the same as plain
  `bios`; `--theme gray|blue` picks the palette. Tabs: **Main** (overview), **Adv** (isolation,
  renderer, pools, chunk size), **Boot** (Splash, Prompt Style, Colour Theme, Sound, Font Size and
  the new **Background self-check** `verify.auto` on/off; pending until F10/save), **Alias**,
  **Cmds**, **Data**, **Diag** (checks run in the background and show per check; F5 reruns; the
  collected results are returned to the core command and saved to `C:\system\logs\bios.log` after
  the screen closes), **Exit**. F1 opens general help; F9 loads Boot defaults or enables every
  command; F10 saves and leaves; Esc/q leaves (asking Y/N/Esc when Boot settings are dirty).
  Footer shows `*unsaved` when Boot settings changed.
- **Aliases:** stored in the VFS setting `aliases` (object name â†’ command text). The Alias tab
  lists them (`New alias...` plus `name = text`), `N` opens the name prompt, Enter edits the
  command, `D`/Delete removes it. Names must match `[a-z][a-z0-9_-]{0,23}` and must not be an
  existing command or alias (the command list comes from the registry manifest in the request);
  command text is trimmed, 1-160 chars, control characters removed. Saving is immediate through
  `CoreApi.setSetting` â†’ VFS. `src/shell/executor.ts` expands an alias at the command position
  only (arguments after it are kept), up to 8 levels, never shadowing a real command or alias and
  stopping on cycles (`expandAlias`). `summary`/`help`/history keep the typed line.
- **Disabling commands:** stored in `commands.disabled` (canonical names). The Cmds tab lists
  every registry command alphabetically with `[ON ]`/`[OFF]`, aliases and summary; Enter/Space
  toggles, F9 enables all, saved immediately. The executor refuses a disabled command with
  `'<name>' is disabled in BIOS. Open bios and enable it on the Commands tab.` (exit 1).
  `bios` itself is refused a toggle and is always exempt, so it can never lock the user out.
- **Wipe all filesystem data (new slate):** the Data tab lists quota/cap/limit/used/free, files,
  journal, persistence and orphan-scan info, then actions: Request Persistence, Back Up Now, Run
  File System Check (returns `runAfter`), and `Wipe ALL filesystem data (start a new slate)`.
  Wipe opens a prompt that only accepts `WIPE` (case-insensitive); on success the worker calls
  `VerifyHost.wipeAll` â†’ `CoreApi.wipeAll` â†’ the core's `resetAll()` (close DB/journal, delete the
  IndexedDB `xzvac` database, remove the OPFS `xzvac` folder, clear caches in memory, log, drafts
  and local/session keys), then the page reloads after 700 ms into a fresh vault. Bug fixed on
  the way: `resetAll` used `localStorage`/`sessionStorage` inside the core worker, where they do
  not exist (so the old `reset` confirm path would throw); it now calls the new page method
  `MainApi.clearLocalData()` (removes `xzvac:*` / `xzvac-*` keys) and guards everything. The
  app-shell Cache Storage is kept so the offline reload still works. Aliases, disabled commands,
  Boot settings, files and checkpoints are all gone after the wipe (e2e-tested). The terminal
  `reset` command benefits from the same fix.

## Storage, journal and crashes

- The journal is OPFS `xzvac/journal/journal.log`, one CRC32-prefixed JSON line per record. A
  record is appended first, then the in-memory tree changes, then IndexedDB batches (50 records
  or 100 ms) record `lastAppliedSeq`. After a successful IndexedDB commit the committed records
  are dropped from the in-memory pending list and the journal is rewritten with only records that
  are not durable yet; `check` reports "no pending records" on a clean boot. Boot replays only
  records newer than `lastAppliedSeq` (`planReplay` in `src/vfs/recovery.ts`) and truncates the
  journal. A torn or corrupt tail stops decoding and leaves earlier records intact.
- Blobs are immutable and content-addressed under `xzvac/blobs/xx/<id>`; `copy` shares the
  source inode's `blobId`. Garbage collection considers the tree plus checkpoint snapshots
  (`blobRefs`), so a checkpoint keeps its bytes after the live file is overwritten or deleted.
- `openBlob`/`writeNewFile` go through the I/O worker pool. The singleton journal and OPFS blob
  handles are owned by the core worker; the Web Lock prevents a second tab from writing at the
  same time (the second tab shows the "moved" screen and can take over).
- The boot path commits first-run folders and clears `C:\system\tmp` before reporting ready;
  drafts are stored in localStorage so clearing temp never loses them.

## Commands and behaviour choices

- **`ping` wording (Â§14.3):** the sample says "Timing HTTPS requests to xzvac host (not an ICMP
  ping):". The command prints the actual origin, e.g. `Timing HTTPS requests to
  http://localhost:4173 (not an ICMP ping):`, because the origin is known and more specific. It
  never prints a TTL, uses `cache: 'no-store'` and a unique `?xz-ping=` query that the service
  worker bypasses, and reports `Failed:` lines for timeouts/non-2xx. The rest of the format
  (`Reply: status=200 time=â€¦ms`, `Sent = â€¦, Received = â€¦, Lost = â€¦`, min/max/average) follows
  the sample.
- **`summary` / `commit`:** rewritten for Summariser v2 (see that section below). `summary`
  shows the change table with symbol facts, rule-based issues and a suggested Conventional Commit
  from the deterministic `src/engine`; `summary <file>` prints the unified diff; `summary <a> <b>`
  compares two checkpoints. `commit` without `-m` prints the rule-built suggestion, asks to
  accept it or lets you type a different message. There is no model and no network request. The
  old `src/lib/diff.ts` line diff was replaced; that file now keeps only path-level change
  detection (`changedFiles`, `blobMap`) and tiny message helpers.
- **`optimize` (Â§15.4):** candidates are JPEG, PNG and WebP over the size floors (JPEG â‰¥ 300 KB,
  PNG/WebP â‰¥ 500 KB), skipping files already marked compressed, animated PNG/WebP, GIF and SVG.
  Output is WebP quality 0.75 and is never resized. `--dry-run` encodes a random sample of up to
  six candidates and prints the estimate with the exact wording (`Now â€¦ -> about â€¦ (saves about
  â€¦)`, the photo-details note, `Nothing was changed.`). A real run prints the loss note, asks
  unless `-y`, keeps only results that are at least 10% smaller and decode to the expected
  dimensions, writes one new blob, and commits one journal record per image (trashed original +
  new inode) before removing the orphan if the commit did not happen. Originals move to the
  trash; the summary reports what `trash empty` would free, accounting for checkpoint
  references. The once-per-session notice at >60% of the effective cap is printed only when
  `optimize.auto = ask`; with `optimize.auto = on`, the idle governor converts the largest
  eligible images one at a time (up to 25 per idle window) until you type, logging each
  conversion.
- **`convert`, `thumbnail`, `rotate`, `ascii`:** still images only. `convert` defaults to WebP,
  supports JPEG/PNG targets, prompts before overwriting unless `-y`, and refuses AVIF with an
  explanatory error. It decodes with `createImageBitmap` and encodes via `OffscreenCanvas` in the
  image worker pool. JPEG output flattens transparency on white. `probe` reads header bytes only.
  Video/audio conversion is not implemented: WebCodecs handles encoded frames only, and
  containers would require adding a demuxer/muxer or FFmpeg, which the dependency rule avoids.
- **`bench` (Â§19.6, Â§27.4):** `write` prints the table header first, then rows, and labels chunk
  size, worker count, Chrome version and UTC date; sweep = chunks 64 KB/256 KB/1 MB Ã— workers
  1/2/4, default 10 files Ã— 1 MB per row (overridable with flags), with one discarded warm-up
  file per combination and cleanup in `finally`. `read` creates files untimed, discards one
  warm-up read and verifies the byte count. `image` reports decode, draw, encode, write and
  total times separately, draws synthetic sources in memory, states that warm-up was not skipped.
  `cat` measures the real `readFirstLines` path on 20/100/500/10,000-line files cold and warm.
  `tree --files N` builds an in-memory `Tree` (not disk I/O), discards a warm-up walk, reports
  walk and first-screen time against the 500 ms budget and states that the 5,000-line viewer and
  terminal writer are excluded. `boot --files N` times `loadAllInodes` + `Tree.load` only and
  says so. `memory --files N` measures whole-origin memory from the page with
  `measureUserAgentSpecificMemory` after adding 10,000 folder entries and waiting 1.5 s; the core
  JS heap is shown when the browser exposes `performance.memory` in that worker (it did not in
  the tested Chrome, so the line says unavailable). `diff --count N` benchmarks the deterministic
  engine in the core worker (500 lines/10 edits, 2,000 lines/50 edits, a fully rewritten 2,000-line
  file and a 2,000-line symbol map; warm-up discarded) and prints real median/worst times; the old
  `summary` model benchmark is gone. `perf` lists the last stored benchmark name/time/first line.
- **`tree`, `cat`/`type`, `more`, `nano`, `notepad` limits:** tree caches sorted children and
  walks iteratively (`bench tree` above); `type`/`cat` reads with slice growth and prints at most
  5,000 lines directly, otherwise hands off to the pager; `more` pages on the alternate screen;
  `nano` opens files over 5 MB read-only and refuses files over 16 MB with a suggestion to use
  `more`, and shows wide characters and tabs with horizontal scrolling; the notepad overlay is
  read-only above 2 MB. `nano` saves to a
  new blob through `saveEditedFile`, clears its draft after saving, autosaves a draft while dirty
  and clears it when the user discards changes on exit. `nano` prompt on leaving unsaved changes
  is `Save changes to '<name>' before closing?   Y Yes   N No   Esc Cancel`.
- **`reset`** prints the file count and size, the backup tip and `Type ERASE to continue:`;
  `-y` does not bypass the typed word. `space` always shows Chrome's quota and XZvac's own cap as
  separate rows. `help` ends with "Type 'help <command>' for details, or 'help --all' for more."
  and groups commands under FILES / IN AND OUT / SYSTEM / TERMINAL.
- **`backup` / `download backup full` (Â§12.4):** a normal backup contains every file under
  `C:\home\user` plus `xzvac-manifest.json`; text-like types are deflated, already-compressed
  media are stored. `download backup full` adds all non-temp system files (logs, settings, saved
  BIOS/check reports), every blob referenced by a checkpoint under `blobs/<id>`, `manifest.json`,
  `meta/settings.json` and `meta/snapshots.json`. Temp output is excluded. Archives are streamed
  to an OPFS temp file in `xzvac/tmp`, then handed to
  the browser as a disk-backed `File`; ZIP64 is used when sizes reach 4 GB or the entry count
  reaches 65,535 (both writer and reader paths are unit-tested, the 65,540-entry case included).
- **`restore` (Â§12.5):** reads the central directory first, validates every entry name with
  `safeEntry`, strips the `home/user` prefix, skips the manifest and folder entries, shows the
  summary and file count, checks the total declared uncompressed size against free space, then
  asks (unless `-y`). Default target is `C:\home\user\restored-YYYY-MM-DD`; `--in-place` writes
  into `C:\home\user` and keeps existing files, naming collisions with `freeName` (`name (2).ext`)
  and reporting them. Each entry is read with a strict limit: inflated data larger than the
  declared size aborts that entry and stops the restore; CRC failures are reported per file.
  Requires uploads to be on for the tab (`fileupload true`).
- **`download <file> at <folder>` (Â§26.8):** the folder is where the file lives, not where it is
  copied to; `user/...` and `user\...` mean `C:\home\user\...` from any working folder. Without
  `at`, the current folder is searched. A missing file reports the searched folder and, when the
  name exists elsewhere under home, suggests the right `download â€¦ at â€¦` line. A folder path
  downloads as `<folder>.zip`.
- **`replay`, `trace`, `tour`:** `replay` stops at the first failing line and destructive
  commands still ask; `trace <command>` runs the command through the normal dispatcher and
  reports only what is really measured (wall time, exit code, VFS read/write counts, IDB commits,
  worker pool), stating that parse/dispatch phases are not separately instrumented. `tour` is
  opt-in only and never starts by itself.
- **`share`:** refuses HTML/XHTML/SVG/XML/JS MIME types and extensions with an explanation,
  creates a tracked `blob:` URL and tries to copy it to the clipboard; it returns an error when
  clipboard access is blocked.

## Tests and what they cover

- **Unit (`npm test`, Vitest, 132 tests):** parser/tokenizer/rawTail/flags/switches,
  calculator, path-level change detection (`changedFiles`, `blobMap`, `formatCounts`,
  `tidyMessage`), ZIP store+deflate round-trip, CRC/limit/corruption/unsupported-method errors,
  ZIP64 end records with 65,540 entries, SHA-256 and CRC32 against platform implementations and
  boundary lengths, journal encoding/corruption/torn tails, replay planning and idempotence, name
  validation/freeName/cleanName/NFC, nano buffer editing/cut/paste/undo/redo/graphemes/wide
  chars/tabs/search, histograms, mutex/mapLimit/Batcher, Levenshtein suggestions, format helpers,
  path helpers, verify report formatting (`summarize`, `postLine`, `formatCheckLines`,
  `formatVerifyReport`) and `launch` argument parsing including the refused `launch help`.
  The Summariser v2 engine tests (`tests/unit/engine.test.ts`, 28 cases) cover: 1,500 random
  line-pair diffs (both sides rebuilt, minimal edit count without patience), 400 random patches
  round-tripped through `applyPatch` with 40 also applied by real `git apply`; touching hunk
  merging; the 3,000-line `+2 -2` case; CRLF and final-newline invisible changes; intra-line
  pairing/highlighting (including hostile HTML escaping) and token-count Dice; moved blocks;
  secret redaction keeping line counts; masking (strings, comments, templates, regex, Python
  triple quotes, unterminated strings); symbol detection for JS/TS, Python, Rust, Go, C, CSS,
  HTML, Markdown and JSON plus symbol comparison (added/removed/renamed/signature/body);
  formatting-only/comments-only/imports-only detection, dependency edits, guard detection and
  impacted caller caps; classification of every commit type with confidence/reasons/messages and
  breaking note; every issue rule with turned-off rules, no-test and brackets/dup cases; report
  generation; preset list/objectives; full prompt section order/table/diff/compact budget drop
  behaviour/diff trimming when required/none-checkpoint snapshot/long fences/secret redaction
  on and off/hunk and file exclusions; section packing; reply extraction, path validation
  (rejection of `..`, absolute, drive, forbidden characters) and atomic multi-file plans
  (modify/new/delete/ambiguous/bad context/duplicate new file).
- **End-to-end (`npm run e2e`, Playwright, 46 tests in real Chrome):** splash timing and layout
  (6-row ANSI Shadow logo lines, not covered by the skull, centred below it, 2 s delay, 1.5 s
  fade, opacity and colour checks, finite two-cycle glitch/scan animations, and the splash
  closing at about 5 s rather than looping), the isolation reload pass skipping the intro,
  banner + prompt + absence of window chrome, plain missing-API message, clean boot check, shell commands/help, upload gate and real file chooser
  imports, `findstr`/`hash`/`wc`/`head`/`tail`/`copy`/`ren`/`which`, `space`, `reset` prompt,
  `more` pager, `ping`, `nano` layout/edit/save/dirty prompt/search/undo, `notepad` overlay
  save/discard, preview dialog, image import/probe/thumbnail/convert/ascii/rotate, `optimize`
  dry-run/real run/trash empty/no-op, every benchmark including `bench diff`, `perf`,
  `commit -m`/`log --commits`/`summary`, backup ZIP contents verified by reading the downloaded
  archive in Node, restore into dated folder and `--in-place` collision rename, single-file,
  folder and `at <folder>` downloads, `eval` gating/confirm/quotes/worker context/CSP/errors,
  `trace`, `bios --quick`, `sysinfo`, `mount`, `fsck`, `net`, `log`, and full offline reload
  through the service worker. The tab tests cover: the `+` dropdown with its three tools, the
  non-closable command tab, the gap between the Command Prompt tab and the `+` button (>= 12 px;
  CSS is 18 px), adding/switching/closing tabs, `launch newtab` for all three tools plus its
  error messages, the Notepad tab (list, open, edit, Ctrl+S, new file, duplicate-name refusal,
  unsaved-change dialogs for close/cancel), the custom Media player tab and the Summariser tab
  (rule-based table, TODO marker issue hint, base checkpoint select, custom message checkpoint,
  checkpoint list, command-line `log --commits` sees it, new change refreshes the summary).
  The Summariser v2 tests cover: `commit -y` printing the rule suggestion/bullets and saving a
  checkpoint; `summary` (file table with symbol facts, possible issues, suggested commit, no
  "Walkthrough"/model), `summary <file>` (coloured unified diff), `summary <a> <b>` (two
  checkpoints by id); `commit` interactive (accept or type a different message); `prompt --out`
  (Markdown with the ordered sections, diff and changed functions), `--preset refactor` (asks for
  a unified diff), `--copy` (clipboard read back), `--no-redact` vs default redaction of
  password/AWS fixtures; the 3,000-line two-edit `+2 -2` case and hostile HTML/backticks staying
  literal inside a longer fence; the Prompt Builder drawer from the Summariser tab with an
  unsaved Notepad buffer (buffer target, diff rows and hunk headers, redacted secret + notice,
  edits kept with the "Options changed" banner, Keep my text vs Regenerate, showing secrets and
  the double-click Copy rule, views Alt+1/2/3, wrap Alt+W, F7 hunk status, Apply patch preview in
  the diff pane, two-click confirm, checkpoint + applied file verified in the vault, second-Esc
  close rule, and zero non-local network requests); and the `apply` command (bad context and
  path-escaping replies change nothing and add no checkpoint; a good reply asks, saves a
  checkpoint first, applies and the file text changes).
  The Media player tests cover: media-only library with All/Audio/Video/Images filters, Play
  list, queue add (`+`), reorder, remove and count, WAV playback from a blob URL (audio card, real
  `paused` state), Play/Pause, auto-advance and stop at the end with loop off, loop off/all/one
  (including a 1 s slideshow wrapping with loop all), shuffle toggle, speed 1.25x on the real
  `playbackRate`, volume 300% (Web Audio path keeps the element at 1 and persists the pref),
  mute label, A-B set/clear, image viewer (natural size, zoom transform, rotate, fit toggle),
  Pause on tab switch, close resetting the player and filter, and the set maker: validation
  messages, playlist / image set / video set creation restricted to eligible files, Escape to
  cancel, playing each kind, Save as playlist, persistence across tab switch and reopen, editing
  and confirming deletion, and sets surviving a full reload.
  The verify / BIOS / recovery tests cover: `verify` reporting Works, Fetched files (precache
  counts, service worker version/cache/control, page resources) and Filesystem data (database,
  inodes, blobs, checkpoints, journal, orphans, hashes) with zero failures on a clean vault, the
  report saved to `/system/logs/verify.json`, `check` and `check --json` through the verify
  worker, deleting one OPFS blob behind XZvac's back and seeing `verify` fail with "1 missing"
  and exit through the failure total; the full-screen BIOS: typing `bios` opens `#bios-full`
  immediately (no POST gate), its box covers the viewport and the tab strip (checked with
  `elementFromPoint`), tabs Main/Adv/Boot/Alias/Cmds/Data/Diag/Exit are present, checks run in
  the background on Diag, Boot's Prompt Style cycles to Unix with `*unsaved`, F10 saves through
  `CoreApi.setSetting` and the prompt/setting survive a reload; alias creation (an existing
  command name is refused; `mylist = dir` is saved and runs in the prompt, surviving a reload);
  Commands tab disables `apply` (running it prints "'apply' is disabled in BIOS... Commands
  tab"), re-enables it and it runs again; Data tab wipe (a wrong confirmation is refused with
  "Type WIPE exactly", `WIPE` deletes everything and reloads: files, checkpoint, `prompt=unix`
  setting and the alias are all gone and the prompt is the default cmd style); `bios --quick`
  prints the checks and writes the log; the recovery box: `launch help` refused in the normal
  prompt for
  `launch help` and `launch newtab help` (no tab, no box, prompt still works), the background
  self-check staying silent after boot, an injected error event opening the box with focus in
  the input, `help` / a normal command / `launch newtab notepad` refused without reaching the
  terminal, `launch help` (and `LAUNCH   HELP` again) running the independent self-check and
  showing recovery help plus Reload/Close, Esc closing a non-fatal box and the prompt working
  again, and a fatal missing-API start showing the box with no Close button where Esc does not
  dismiss it.
- **Not automated here:** the one-time old-model cache cleanup offer (a fresh profile has no old
  model cache); `share` clipboard; `update`; a real second-tab lock takeover UI (the Web Lock
  itself is in `src/boot/lock.ts`); fullscreen and picture-in-picture (browser UI not shown in
  headless Playwright); real video decoding in the Media player - tests play real WAV audio and
  real PNG images, while the `.mp4` used for the video-set test is deliberately a tiny
  placeholder used only for classification, so the video decode path is shared with the tested
  `<video>` element but not exercised with a real encoded movie; the drawer's virtualised diff
  branch (over 2,500 rows) and the < 900 px narrow-screen tabs are not clicked through; the
  section 4 budgets were measured with `bench diff` on the build machine, not an N250, and the
  drawer UI budgets are not instrumented; and a genuinely crashing core worker or verify worker
  in the browser (the recovery tests trigger the error-event path, a fatal start and a missing
  blob, but do not kill a worker process mid-command). GitHub Pages deployment is done by the
  workflow on push and was smoke-checked live, but is not part of the Playwright suite.

## v1.0.2: IDE Notepad, Oniguruma Shiki highlighting and the v3 deterministic engine

Implements the v1.0.2 request (hyper-improved deterministic Summariser with better context and
commit messages; hyper-improved IDE Notepad for 20-35 MB files with local Shiki/Oniguruma WASM
highlighting and a smart file system). Version bumped to 1.0.2.

- **Summariser v3 engine (still 100% deterministic, AI-free, offline):** new pure-TypeScript
  modules under `src/engine/` (`model`, `heuristics`, `source`, `imports`, `graph`, `words`,
  `infer`, `signals`, `context`, `commit`, `optimize`, `analysis`) layered on the existing
  diff/report pipeline. `analyzeWorkspace(input)` builds a source model for each changed file,
  a workspace import graph (relative/alias/external/builtin resolution, layers, cycles,
  frameworks, entry points, symbol index, orphan exports, external dependency map), word-level
  source edits, per-file inference (intents, behaviour deltas, API contracts, risks, review
  focus, test suggestions, blast radius, related files, new/removed imports/exports/routes/env/
  calls) and workspace signals (risk grade/factors, breaking items, migration notes, dependency/
  route/env changes, missing tests/docs, dangling imports, reading order, headline, keywords).
  `commitPlanFor` produces a conventional header (type/scope/optional `!`), body bullets, footer,
  alternatives with scores, confidence reasons, PR title/body, branch name, changelog and release
  note. `contextPackFor` produces prioritised context sections, related files, call chains,
  history matches and a repo map; `prompt-core.ts` keeps the existing prompt section output for
  existing inputs and appends optional v3 sections before secret redaction and `pack()`.
  `promptData` attaches a compact `PromptAnalysisSummary` for the drawer; `tabSummary` uses the
  full in-worker analysis. Existing `classifyFiles` semantics, tests and e2e-visible strings
  (`Suggested commit ... confidence`, `Suggested checkpoint message`, `Possible issues`, `FILE`,
  `1 file changed, +N -M`, prompt target/redaction) are unchanged and the workspace `summary`
  text stays free of the literal words the e2e suite guards (`model`, `Walkthrough`).
- **Notepad IDE architecture:** `NotepadTab` moved to a lazy `xz-notepad` chunk
  (`src/ui/notepad/{notepad-tab,small-editor,large-editor,highlight,util}.ts` + `notepad.css`).
  `workspace.ts` dynamically imports it on first Notepad open and exposes `this.notepad` for the
  Summariser's `promptState()` (`{ path, text, cursorLine }`), so the command prompt never pays
  for the editor. Small/medium files (<= 2 MB) keep the native `#nt-text` textarea as the real
  input (transparent text, white caret) over a token overlay `#nt-hl` and line-number gutter with
  exact shared metrics (16 px/20 px, `8px 10px` padding, `tab-size:4`), only tokenising the
  visible window plus overscan/context. Larger files switch to `LargeEditor`
  (`data-mode="large"`): a line-array model with cached text, virtualised rows, scaled sizer for
  deep documents (cap 30,000,000 px), horizontal chunking for lines over 20,000 chars, selection
  rectangles and caret overlay in `#nt-large`, and `#nt-text` reduced to a 1 px invisible input
  proxy that keeps keyboard/IME/paste/copy/cut/input events working for existing tests and
  accessibility. Both editors support undo/redo, find/replace/replace-all, go-to-line
  (`Ctrl+F`/`Ctrl+H`/`Ctrl+G`), `Ctrl+S`, `Tab`/`Shift+Tab` indent (2 spaces), and the old
  `#nt-*` IDs and messages are preserved. New DOM is `#nt-findbar` controls, `#nt-editor`,
  `#nt-gutter`, `#nt-hl`, `#nt-large*` and `#nt-lang`; all legacy IDs remain. Token rendering
  uses `textContent` only (never `innerHTML`).
- **Smart language detection:** `src/lib/languages.ts` is a dependency-free registry of 75
  languages with extensions/filenames and content heuristics (`detectLanguage(pathOrName,
  contentSample)` -> `{ id, label, confidence, source }`, `languageLabel`, `isKnownLanguage`,
  `PLAIN_TEXT`). Content heuristics run on the first 8 KB and cover shebangs, doctype/HTML/XML,
  JSON, diff, Dockerfile, bat, Vue/Svelte, Java/C#/Dart/Go/Rust/Python/Ruby/Lua/Perl/Elixir/
  Erlang/Clojure/Zig/Haskell/Scala/OCaml/Swift/Kotlin, C/C++ headers, TS/JS, CSS/SCSS, SQL,
  GraphQL, shell/PowerShell, Markdown, TOML/INI/YAML, XML. Filename wins; unknown/plain
  extensions use content; `.h`/`.m` disambiguate from content; `.blade.php` is handled as a
  compound extension; unresolved files fall back to plain text (no grammar load). The core
  worker annotates `TabTextFile.language` from names (list) and `TabReadText.language` from name
  + first 8 KB sample; protocol fields `language` were added and `readOnly` is always `false`
  (kept for compatibility). Tab text limit is 64 MB (`TAB_TEXT_LIMIT`).
- **Shiki + Oniguruma WASM, lazy by construction:** added `shiki@4.8.3` (package.json/lockfile).
  `highlight.ts` uses `createHighlighterCore` + `createOnigurumaEngine` imported dynamically on
  the first grammar request; the engine fetches the local `shiki/onig.wasm` (466,610 bytes
  copied from `node_modules/shiki/dist/onig.wasm`) via `new URL('shiki/onig.wasm',
  document.baseURI)` and returns its ArrayBuffer. `LANGUAGE_LOADERS` is an explicit literal
  dynamic-import map per language id so Rollup emits one `xz-lang-<lang>` chunk per grammar;
  grammar-to-grammar dependencies are separate chunks fetched only when that grammar needs them.
  The flat cmd TextMate theme (`xz-cmd`) uses the Windows console palette; `tokenize` returns
  plain token arrays. Nothing about Shiki or grammars is in the boot graph. `index.html` CSP adds
  `'wasm-unsafe-eval'` to `script-src` (required to compile the local WASM under CSP). Failed
  grammar loads are isolated so the editor stays usable as plain text.
- **Vite chunk graph (Rolldown `codeSplitting`):** `vite.config.ts` uses explicit groups with
  `includeDependenciesRecursively: false` and priority: `xz-lang-<id>` (grammar module),
  `xz-shiki` (Shiki/Oniguruma deps), `xz-engine` (src/engine), `xz-notepad` (src/ui/notepad),
  `xz-format` (src/shell/format.ts) and `xz-languages` (src/lib/languages.ts), with
  `chunkFileNames` `assets/[name]-[hash].js` for `xz-*` and `assets/cmd-[name]-[hash].js`
  otherwise. Splitting format/languages stops the old bug where `index` statically imported
  format from the lazy notepad chunk and Vite modulepreloaded it at boot: `dist/index.html` now
  has no modulepreload for notepad/shiki/engine and `index-*.js` has no static imports. Boot
  loads only `index-*.js` plus the core worker's small `xz-format` chunk; opening Notepad loads
  `xz-notepad`, its CSS, `xz-languages`, and on the first recognised file the Shiki runtime +
  onig.wasm + exactly one grammar chunk (e.g. `xz-lang-python`). `scripts/inject-precache.mjs`
  excludes `assets/xz-lang-*` from precache; `public/sw.js` runtime-caches same-origin `/assets/`
  and `/shiki/` responses (excluding `/llm-`) so a grammar fetched once works offline. Editor
  and Shiki runtime chunks (`xz-notepad`, `xz-shiki`, `xz-common`/`xz-format`/`xz-languages`,
  `xz-engine`) and `shiki/onig.wasm` are precached so Notepad/Shiki work offline after first boot.
  Budgets after the change: index 126.5 KB / 130, core worker 36.6 KB / 40 (+ 1.7 KB shared
  xz-format), verify 18.3 / 20, largest cmd chunk 10.2 KB / 15, index.html 5.9 / 8, font 22.1 / 30;
  `xz-notepad` 13.6 KB gz, `xz-shiki` 41.6 KB gz and `xz-engine` 60.9 KB gz are shared lazy
  chunks outside the per-`cmd-*` rule. The worker build also emits its own copies of the tiny
  `xz-format`/`xz-languages` chunks for the worker graph; they are only fetched when the worker
  loads `cmd-tabs-core` (a few KB gz total) and do not affect the boot graph.
- **Tests added:** `tests/unit/languages.test.ts` (registry integrity, extensions, filenames,
  ambiguous `.h`/`.m`, content heuristics, shebang, 8 KB sample, fallback) and
  `tests/unit/engine-v3.test.ts` (models/graph/inferences, deterministic commit plan, context
  pack/helpers, empty/oversized inputs). New `tests/e2e/notepad-ide.spec.ts` covers: no lazy
  editor/Shiki/grammar requests at boot; language labels in the file list; Python highlight with
  only `xz-lang-python` fetched; find/replace/go-to and Ctrl+S saved content visible to `type`;
  opening Rust fetches only the Rust grammar and content-only detection (`mystery` with Python
  shebang) labels Python; a 24 MB `.ts` file opens in `data-mode="large"` in ~0.1 s with a
  windowed DOM, virtual scroll, syntax spans, typing at the end, Ctrl+S, `tail` verification and
  find jumping to the new line; and offline reload after one online Shiki load still highlights
  Python. Unit suite is 144 tests / 14 files.

## v1.0.6: GitHub-style IDE (renamed from Notepad), saved builds, file operations, local-only cleanup and performance

The v1.0.2 release was first saved as a build (git tag `v1.0.2` on commit `75518bd`, also
recorded in `src/shell/builds.ts`); the next build worked on here is **v1.0.6**.

- **Saved builds and version switching:** `src/shell/builds.ts` is the saved-build catalogue:
  `v1.0.2` (`75518bd`, "IDE Notepad with Shiki Oniguruma highlighting and deterministic
  Summariser v3") and `v1.0.6` (this build). The active build is persisted in VFS setting
  `build.activeVersion`; an unknown value falls back to the bundled `__VERSION__`. New commands:
  `builds` lists saved builds with the active marker, bundled code version and notes; `change
  version vx.x.x` (accepts `v1.0.2` or `1.0.2`) switches to one of the saved builds, refusing
  unsaved versions with the saved list and reporting already-active builds. `version`, `env`,
  `sysinfo`, `check`, `bios` (including `bios --quick` via the request's `version`), backup
  manifests and the boot banner read the active build; `main.ts` uses `report.version` from the
  worker boot report. The bundled code stays v1.0.6: choosing v1.0.2 switches the reported saved
  build identity only (the IDE shows a `Bundled code v1.0.6 (showing saved build identity only)`
  note in `builds`). Package/lockfile/fallback version bumped to 1.0.6.
- **GitHub-style multi-repository IDE:** the IDE tab (renamed from Notepad) is a flat, square,
  IBM-VGA GitHub-like workspace themed for XZvac. **Repositories:** up to **1000** total including the
  default `home` repository (`/home/user`); each new repository is a folder under
  `/home/user/repos/<name>` (folders created there from the command line are auto-adopted on
  sync, and removed folders drop out of the repo list). The sidebar lists repositories with
  file/issue counts and a search box, plus the Saved builds list and active version badge. A
  `New repository` modal creates a repo with name, description and an optional initialized
  `README.md` + `Initial commit`; the 1000 cap is enforced with `repoLimitReached` and a clear
  "Repository limit reached (1000 repositories)" error. All metadata is stored in VFS setting
  `ide.state.v1`. **Local-only cleanup:** there is no Settings tab/view, no visibility
  (public/private) badge or select, no topics/website form and no remote semantics; Duplicate
  and Delete repository buttons sit in the repository header (`Delete` is disabled for the
  default `home` repo).
- **Repository sections (everything GitHub-like, tailored to the local app):**
  - **Code:** repository header (owner/name, description, star toggle, branch selector, New
    branch, Add file/Add folder/Upload, Duplicate/Delete repository), a topbar status line
    (`#gh-status`) that shows notices on every section, nav counts, file tree with nested
    folders (collapsible, `.gh-dir` rows; files keep `.tool-item` + `.nt-file-lang` for existing
    selectors), folder selection for the new-file target, New file/New folder/Copy/Paste/Move/
    Rename/Delete/Refresh, a clickable root breadcrumb (`#gh-tree-path`), file filter (`Ctrl+P`
    focuses it, `Escape` clears it), tree keyboard shortcuts (`Ctrl+C` copy, `Ctrl+V` paste, `F2`
    rename, `Delete` delete when the tree pane is focused), Upload (explicit hidden file input;
    imports into the selected folder via `core.importFiles(..., true)` so the IDE upload button
    works without the terminal `fileupload true` gate, while the terminal `import` command still
    requires it), README preview on the repo home (structured, safe DOM rendering, no raw HTML)
    and an About panel (description, files/branches/commits/size, language percentages, recent
    commits).
  - **Editor:** unchanged lazy Shiki/Oniguruma highlighting and small/large editors, now framed
    by editor breadcrumb, file name, state, Find, Save, Reload, Close and a commit box
    (branch + message + **Commit changes**; saves a dirty buffer first, then commits the repo).
    Legacy IDs/messages/behaviour (`#nt-*`, Ctrl+S, find/replace/go-to, `Saved <name>`, state
    labels, duplicate-name error, unsaved-close confirm, `promptState()`) are preserved.
  - **Commits:** each commit captures the repository text files (text up to 64 KB per file in the
    branch snapshot; larger/binary files store size/mtime with `truncated`), compares against the
    branch head snapshot, computes per-file line add/remove stats (LCS for small diffs, multiset
    fallback for huge files) and stores archived before/after previews clipped to 16 KB (60
    diffs max per commit). Commit history is capped at 50 commits per repo (oldest dropped);
    the Commits view lists commits and shows changed files, stats and before/after diff previews.
  - **Branches / pull requests:** branches are real branch records with their own head commit and
    snapshot; creating a branch copies the current branch head/snapshot and switches to it.
    Working files are shared between branches in this local IDE (switching a branch changes the
    commit target and history view, not the VFS files); a branch commit records the diff against
    that branch's head snapshot. Pull requests compare head vs base branch snapshots, store
    changed files/stats, support comments, merge (creates a merge commit on the base branch and
    moves the base head/snapshot to the head snapshot), close and reopen.
  - **Issues:** open/closed/all filter, create with title/body/labels (`bug`, `enhancement`,
    `question`, `documentation`, `good first issue`), detail view with body, comments, close and
    reopen.
  - **Actions:** local deterministic **Checks** workflow scans text files (up to 200 files /
    256 KB each) and reports README present, merge conflict markers, obvious secret assignments,
    TODO/FIXME/HACK markers, files over 5 MB and files scanned; runs are stored with
    pass/warn/fail results and a conclusion.
  - **Releases:** create tagged releases (tag unique, optional title/notes, target commit from
    current branch history or latest), list and inspect them.
  - **File operations (copy/paste/move/delete):** backend `copyPath` and `movePath` requests with
    a per-tab IDE clipboard. Copy uses VFS `cloneFile` (copy-on-write immutable blob sharing) for
    files and recursively clones folders through `copyNodeInto`; pasting into a folder where the
    name already exists creates a unique `"name copy"`, `"name copy 2"`, ... name (preserving the
    file extension) instead of overwriting; copy/paste works across repositories via
    `fromRepoId`; moving validates the destination folder, prevents moving a folder into itself
    and rejects name conflicts; deleting uses `deleteOps` including descendants and clears the
    open editor when it was inside the deleted path. UI buttons and keyboard shortcuts call the
    same functions; `updateTreeActions` disables unavailable actions.
  - **Duplicating / deleting repositories:** header buttons instead of Settings. Duplicate
    copies files and metadata, respects the cap and confirms unsaved changes; Delete confirms,
    removes folder + metadata and returns to `home`; default `home` cannot be deleted.
- **Performance and streamlining:** `Tree.version` now increments on every structural VFS
  change; the IDE `summaryCache` keys repo summaries by tree version + repo `updatedAt` (cleared
  on metadata writes) so repeated state/tree responses do not re-walk every repository unless
  something changed. `refreshAll` is one worker round trip (tree response carries state + repo
  view) with a fallback only when the selected repo disappeared; `applyResult` no longer renders
  the tree/home twice per response; the repo list and tree build into a `DocumentFragment` to
  reduce reflows; modal/copy/move/paste updates reuse the same response instead of re-fetching.
  QoL fixes: persistent topbar status message (`#gh-status`), clickable root breadcrumb, Escape
  clears repo/file filters, `Ctrl+P` quick file filter, file action shortcuts, shortcut hints
  on buttons, `Ctrl+Enter`/Enter commit from the message box, unsaved-change guards on repo
  switches, and a single source of truth for tree/path selection.
- **Backend and chunks:** all IDE operations go through one `CoreApi.tabIde(req)` union call;
  `core.worker.ts` lazily imports `src/shell/ide-core.ts` (`cmd-ide-core` chunk, 8.4 KB gzip,
  well inside the 15 KB `cmd-*` budget) so the core worker stays at 37.2 KB / 40 KB. The frontend
  is still in the lazy `xz-notepad` chunk; its static markup lives in
  `src/ui/notepad/notepad-markup.ts` and is injected when the lazy IDE chunk loads, keeping
  `index.html` at 5.3 KB gzip (under 8 KB) and boot free of editor/Shiki/grammar chunks.
  `xz-notepad` is 26.5 KB gzip (+3.4 KB CSS), `xz-shiki` 41.6 KB gzip; grammar chunks remain
  on-demand and outside the precache.
- **Tests:** new `tests/unit/builds.test.ts` (saved catalogue, version normalisation, active
  fallback) and `tests/unit/ide-core.test.ts` (repo/branch validation, 1000 cap boundary, line
  diff stats, snapshot diffs, diff clipping) bring the unit suite to **152 tests / 16 files**.
  New `tests/e2e/github-ide.spec.ts` covers repository creation with README, folders, new file
  save, upload, commit history + detail diff, file copy/paste/move/delete (including unique copy
  names and recursive folder copy), branch/commit/PR merge, issues + comments + close/filter,
  Actions checks, releases, header duplicate/delete, absence of Settings/visibility UI, VFS
  visibility of the repo, command-line folder adoption, and saved builds (`change version v1.0.2` ->
  `version`/`env`/`sysinfo`/`bios --quick`/reload persistence -> back to `v1.0.6`, invalid
  versions and usage). Full e2e suite is **51 tests / 15 specs**.

## v1.0.6 IDE pass 2: virtualisation, token/metadata caching, batched VFS ops and undo

All of the first IDE performance brainstorm list was implemented after the local-only/file-operation pass:

- **Virtualised and diff-updated file tree:** backend tree cap raised to 50,000 nodes; `#nt-files` renders
  only the visible row window (26 px fixed rows + overscan via `treeWindowRange`, top/bottom
  spacers) and reuses cached row buttons keyed by path (checked in `treeRowEls`, cache bounded
  to ~220 entries) so selection/collapse changes only update classes/selected/aria/padding on
  existing rows instead of recreating them. Scroll rendering is coalesced with
  `requestAnimationFrame`. Filtering searches all nodes (including collapsed folders) while
  still virtualising the result.
- **Shiki token cache:** `highlight.tokenize` keeps an LRU keyed by language + exact code slice
  (48 entries / 2M characters max). Tab switches and scrolling back to an earlier viewport window
  reuse token arrays; edits change the key and old entries evict automatically.
- **Persistent per-repo index + tree cache:** `Vfs.revision` (persisted journal/IDB sequence) is
  exposed; `repoSummary` stores/reuses `repo.index = {revision, files, bytes}` in `ide.state.v1`;
  `saveStore` advances untouched repos' index revisions and only invalidates a touched repo when
  the VFS revision moved. On reload an unchanged repo list reuses the persisted index without
  walking folders. `treeCache` (12 entries) avoids re-walking/re-reading README for unchanged
  repo branch/revision combinations.
- **Lazy section metadata:** `IdeRepoView` is now light (summary, branches, recent 5 commits,
  undo/redo state); it no longer carries commits/issues/PRs/releases/runs. A new `meta` request
  loads one section only when its tab opens; mutation results attach only the section they changed.
  PR merge invalidates cached commits when `repo.commitCount` changes; switching repositories
  resets section caches.
- **Batched VFS operations and IDE undo/redo:** recursive copy builds one `Op[]` plan for the
  whole item/batch sharing immutable blobs (one `vfs.apply`); multi-item paste/move/delete use
  `copyItems`, `moveItems`, `deleteItems` in one apply. Delete is a soft delete moved under
  `/system/tmp/ide-undo/d-...` (blobs stay referenced so undo restores exact nodes), with a
  per-repo 30-entry undo stack and redo stack. `undo`/`redo` requests (toolbar buttons and
  `Ctrl+Z`/`Ctrl+Y` in the tree pane) restore create, copy, move, rename and delete batches;
  document paths are reconciled after undo/redo.
- **More quality-of-life:** Ctrl/Cmd+click multi-select, Shift+click range select, Ctrl+A select
  visible rows, Escape clears selection, drag files/folders onto folder rows (or root/tree area)
  to move (multi-selection drags together), segmented clickable breadcrumb trail, inline editor
  preview pane (Markdown rendered; other files first 300 lines/120k chars; live while typing small
  files; skipped per keystroke for large virtualised editors), shortcut hints on buttons,
  ancestor folders auto-expand after open/save/move/paste, selection pruning after tree changes,
  and loading/error messages for lazy sections.
- **Tests:** unit suite **155 tests / 17 files** (`tree-virtual.test.ts` covers window math);
  e2e suite **53 tests / 16 specs** with `tests/e2e/ide-qol.spec.ts` covering inline preview,
  breadcrumb segments, multi-select copy/paste/move/delete, undo/redo, synthetic drag-and-drop
  move, and a 120-file virtualised tree scroll/filter test. Budgets: `cmd-ide-core` 10.5 KB /
  15 KB, core worker 37.3 KB / 40 KB, index 126.5 KB / 130 KB, `index.html` 5.3 KB / 8 KB;
  `xz-notepad` 30.2 KB gzip (+3.7 KB CSS), `xz-shiki` 41.6 KB gzip.

## More performance ideas (brainstorm, not yet implemented)

- Incremental DOM diffing inside the virtualised tree window (cached rows are re-appended to the
  visible window) and keyboard roving focus across virtual rows.
- Persist the IDE clipboard + undo history in IndexedDB with a visible history panel and automatic
  cleanup of abandoned soft-delete trash beyond the undo window.
- Split the remaining Issues/PRs/Releases/Commit-detail frontend renderers into tiny lazy chunks
  (metadata requests are already lazy) and virtualise very long commit/issue lists.
- Incremental Shiki re-tokenisation of only changed lines and idle-time pre-warming of the highlighter.
- Persist the selected repository and tree scroll/expanded-folder state between reloads, and add
  background prefetch for the next likely repository.

## v1.0.8: deterministic Review/Insights in the IDE, fix evidence and Summariser review scan

Version bumped to **1.0.8**; saved builds now list v1.0.2, v1.0.6 and **v1.0.8** (bundled code
1.0.8; `change version` can switch to any saved build). Implements the full deterministic
review/insights plan in the IDE and the Summariser.

- **Review scanner engine (`src/engine/review.ts`):** pure offline TypeScript rule engine with
  metadata (`REVIEW_RULES`: id, title, category, severity, confidence, description, suggestion)
  and 20 rule families: hardcoded secrets (redacted display evidence, hashed fingerprint),
  eval/new Function, shell command injection patterns, SQL concatenation, unsafe innerHTML /
  dangerouslySetInnerHTML, document.write, weak MD5/SHA-1 crypto, insecure http URLs, merge
  conflict markers, invalid JSON, unbalanced brackets, swallowed catch/except, loose equality,
  leftover debug output (debugger/console/print), loose TypeScript escapes, TODO/FIXME/HACK
  markers, long functions (>80 lines, brace/indent heuristic), deep nesting, duplicate 6-line
  blocks and large files. Findings are deterministic sorted by path/line/rule with stable
  line-independent fingerprints (`rule + path + normalised evidence + occurrence`, hashed) so
  code movement does not lose identity; evidence is clipped/redacted for display.
- **Delta model + risk:** `scanReviewFiles`, `diffReviewFindings` (new/fixed/still/improved/
  worsened/current; severity changes annotate beforeSeverity), `reviewRisk` (confidence-weighted
  score 0-100, low/medium/high/critical grade, top rule/category factors), and `parseFixLinks` /
  `parseMentionLinks` (supports both `Fixes #12` and `Fix debug output (#12)` style messages).
- **IDE backend:** new `review` request with scopes `working` (working tree vs current branch
  head; current status when no commits), `branch` (current branch vs main), `file` (selected
  file vs branch snapshot), `commit` (archived commit diffs; defaults to branch head) and `pr`
  (base vs head branch snapshots; defaults to latest PR). Results include findings with
  suppressed flags, active counts, risk, limits/approximate flags, suppressions and
  `issueFixes` evidence. `suppressFinding` / `unsuppressFinding` persist per-repo suppressions
  in `ide.state.v1`. Working scans cache by repo id + VFS revision; commit fixed-finding scans
  cache by repo/commit; scans are capped (400 files / 256 KB per file / 4M chars) and report
  limits honestly. Per-repo file reads for summaries/snapshots/commit diffs are capped and
  deterministic.
- **Issue fix evidence:** issues created from a finding store its `origin` fingerprint/rule/path/
  line. `computeIssueEvidence` links commits referencing `#N` (fix links and mentions), PRs
  mentioning it, fixed findings from linked commits, test changes and Checks runs, and
  classifies closed issues as **verified** (origin gone / fixed finding plus tests changed or
  Checks passed), **likely** (evidence without test/check proof), **unverified** (no evidence or
  origin still present), or **regressed** (origin reappeared after a linked fix commit); open
  issues stay **open** with any available evidence. Issue meta responses attach evidence; the
  Issues detail renders a Fix evidence box with status, summary, commits, PRs, fixed findings,
  tests/checks indicators.
- **Commit / PR review:** commit detail responses include a full review result for that commit's
  diffs; commit detail UI shows a compact review brief (risk, counts, fixed/new/error findings,
  linked issue evidence). PR meta entries include a review result (base vs head snapshots) and
  linked issue numbers, rendered in PR detail. All runs lazy in the worker via dynamic
  `import('../engine/review')` so normal IDE boot/tree responses do not load the scanner.
- **IDE Review UI:** new **Review** tab with scope selector (working tree vs last commit, branch
  vs main, selected file, latest commit, latest pull request), Scan button, suppressed toggle,
  summary chips (new/fixed/still/improved/worsened/errors/warnings/notes/suppressed, risk
  score/grade, risk factors, limits, scanned files), linked issue fix-evidence cards (View
  issue), and finding cards with status/severity/rule/path:line/confidence, message, evidence,
  suggestion and actions Open at line, Create issue (prefilled modal storing origin; labels
  bug/enhancement), Suppress (reason modal) and Unsuppress. Review count pill updates from the
  latest scan; picking the Review tab always refreshes the scan.
- **Summariser integration:** `tabSummaryDetailed` now appends a **Review scan** section after
  Possible issues: deterministic review of old/new texts, counts (new/fixed/still/improved/
  worsened), risk score/grade and up to 12 high-signal findings (fixed/new/worsened/error), still
  free of model/network use and avoiding e2e-guarded words. `xz-engine` now contains the
  scanner and grows to 65.8 KB gzip (still a lazy shared chunk).
- **Rule scanning fixes/tests:** unit suite **161 tests / 18 files** (new `review.test.ts`
  covers security/correctness/maintainability rules, clean code, invalid JSON/brackets, large
  files, delta statuses/fingerprints, risk and link parsing). E2E suite **54 tests / 17 specs**
  (new `ide-review.spec.ts` covers working scan, creating an issue from a finding, suppression/
  unsuppression, fix commit with `(#1)`, Checks, verified issue evidence, commit review brief,
  and file/commit scopes). Budgets: `cmd-ide-core` 13.8 KB / 15 KB, core worker 37.4 KB / 40 KB,
  index 126.5 KB / 130 KB, `index.html` 5.3 KB / 8 KB; `xz-notepad` 33.0 KB gzip (+4.0 KB CSS),
  `xz-shiki` 41.6 KB gzip.

## v1.0.15: inline diagnostics, semantic-lite review, PR merge gate, ranges, history and bulk actions

Version bumped to **1.0.15**; saved builds now list v1.0.2, v1.0.6, v1.0.8 and **v1.0.15**
(bundled code 1.0.15; `change version` can switch to any saved build). This release folds the
v1.0.8 Review/Insights work (committed together for the first time here) and adds the follow-up
roadmap, all still deterministic, offline and AI-free.

- **Semantic-lite rules (`review.ts`):** seven new rules — `broken-import` (relative JS/TS and
  Python imports that do not resolve within the repository file set), `floating-promise`
  (unawaited async calls), `null-deref` (un-guarded property access after a query lookup),
  `unreachable-code` (statements after return/throw), `missing-return` (non-void function with
  no return), `resource-leak` (opened file descriptors not closed) and `await-in-loop` (await
  inside a classic for loop). `scanImportIssuesForFile` exposes single-file import validation
  for the client-side diagnostics pass.
- **Cross-file insights:** `analyzeReviewChange(before, after)` returns changed files, added and
  removed line counts, added/removed exported API names, files importing changed modules, added
  or removed routes, environment variables and manifest/lockfile notes. Review results carry
  `insights` for every scope.
- **Ranges and history:** `review` now accepts `scope: 'range'` with `from`/`to` commit ids
  (snapshots reconstructed from the branch snapshot plus commit diffs; approximation limits are
  reported honestly). Every review scan appends a history entry (cap 30) to the per-repo
  `reviewHistory` in `ide.state.v1`; results return recent history/trends. Scans use the
  per-file findings cache.
- **PR merge gate:** `IdePullRequest.mergeGate` blocks merging while the PR introduces
  new/worsened error findings or regresses a linked issue's fix evidence; warnings are reported
  as notes so warning-only PRs still merge. Merge enforcement re-runs the PR review server-side
  and refuses with the blocker list; PR detail shows a ready/blocked box, disables the merge
  button and annotates changed files with per-file new/fixed findings.
- **Fix evidence `strong`:** closed issues with concrete evidence (fixed finding or removed
  origin) but without test/check proof are classified `strong` between `verified` and `likely`.
- **Inline editor diagnostics:** while editing, the open file is scanned after a short debounce
  (files over 1 MB or binary are skipped), with unresolved-import checks against the tree.
  Gutter line numbers get severity markers and titles; a diagnostics bar shows `n/N` with
  Prev/Next (F8 / Shift+F8), Issue, Suppress and Review buttons; clicking a gutter line selects
  its finding and F8 jumps to the line. Suppressions are respected. Ctrl+Shift+R rescans the
  Review tab; F8 also steps through Review cards.
- **Pre-commit scan:** `Commit changes` runs a working-tree review first and asks for
  confirmation when new/current errors exist (cancelling leaves the commit uncreated);
  warnings are reported without blocking.
- **Review tab filters/bulk/UI:** severity, status and free-text filters; progressive paging
  (80 findings per step with `n of m`); select checkboxes with bulk Create issues, Suppress and
  Copy Markdown; insights, history and issue-evidence summaries; commit detail annotates diff
  files/rows with fixed/new finding chips.
- **Tests:** unit suite **164 tests / 18 files** (review tests extended for the new rules,
  import resolution and change insights; builds/version assertions updated for v1.0.15). E2E
  suite **55 tests / 18 specs** (`ide-v15.spec.ts` covers inline diagnostics, gutter click,
  filters, bulk suppress/unsuppress, pre-commit confirm/cancel, and the PR merge gate blocking a
  risky branch; `ide-review.spec.ts` also exercises the commit-range scope). Budgets:
  `cmd-ide-core` 14.9 KB / 15 KB, core worker 37.5 KB / 40 KB, index 126.5 KB / 130 KB,
  `index.html` 5.3 KB / 8 KB; `xz-notepad` 37.1 KB gzip (+4.3 KB CSS), `xz-shiki` 41.5 KB,
  `xz-engine` 68.5 KB.

## v1.0.16: audit fixes, engine hardening, memory and performance optimisations

Version bumped to **1.0.16**; saved builds now list v1.0.2, v1.0.6, v1.0.8, v1.0.15 and
**v1.0.16** (bundled code 1.0.16; `change version` can switch to any saved build). This is an
audit release: behaviour, deterministic/offline/no-AI guarantees and saved-build identities stay
the same, with cross-cutting fixes and resource reductions.

- **Engine correctness and performance:** route handlers are captured after the path argument
  (including a trailing semicolon); Python `__all__` exports read real literals; comment parsing is
  language-aware and handles inline block comments; commit validation keeps the first body line
  and rejects generic scopes (`index`, `main`, `mod`, `lib`, `app`). Import resolution caches
  prepared alias/package/Go/Python indexes; symbol reference scanning tokenises masked lines once;
  symbol maps/markdown headings/JSON blocks precompute structure and comparisons cache tokens;
  `findImpacted` uses count maps; Myers diff skips empty sides; intraline lines cache tokens;
  report/context/signal lookups use `reportByPath` maps.
- **Review scanner fixes:** stable fingerprints and new/fixed classification, accurate evidence
  and config handling, and the semantic-lite/cross-file passes share the prepared engine data.
- **VFS, workers and UI:** VFS GC/snapshot/journal recovery and text-cache handling tightened;
  core worker mutates behind guards, persists history and blocks idle release races; notepad/editor
  replaceAll, undo, gutter and cursor races fixed; prompt/workspace listeners cleaned up; media
  queue duplicate checks use a Set; **nano drafts are keyed by full path** so same-named files in
  different folders cannot overwrite each other; verify worker reads BIOS settings via DB only and
  runs DB/OPFS reads in parallel.
- **IDE core:** review caches are bounded and cleared per repo; issue evidence memoises commit/PR
  links and working-tree fingerprints; the chunk still fits its 15 KB gzip budget after compaction.
- **Tests:** unit suite **170 tests / 19 files** (added `audit.test.ts` regression coverage);
  E2E suite **55 tests / 18 specs** all passing. Budgets: `cmd-ide-core` 15.0 KB / 15 KB,
  core worker 37.7 KB / 40 KB, index 126.5 KB / 130 KB, verify worker 18.3 KB / 20 KB,
  `index.html` 5.3 KB / 8 KB; `xz-notepad` 37.5 KB gzip (+4.3 KB CSS), `xz-shiki` 41.5 KB,
  `xz-engine` 69.4 KB.

## v1.0.16 follow-up: binary file selection in the IDE and the full user guide

- **Non-text files in the IDE tree:** clicking a binary/non-text file previously stopped at the
  failed `tabReadText` and left nothing selected, so Delete, Copy, Move and Rename stayed
  disabled unless the row was modifier-clicked. `NotepadTab.openFile` now selects the clicked
  row (`selectSingle`, anchor, tree re-render and toolbar state refresh) when the text read
  fails, keeps the explanatory error, and moves the unsaved-changes confirmation after a
  successful read. Backend deletes already handled any inode, so no core-worker change was
  needed. E2E `github-ide.spec.ts` uploads a PNG, clicks it, verifies selection and an enabled
  Delete button, and deletes it through the toolbar.
- **In-app user guide:** `start guide` (and its `open` alias) lazy-loads
  `src/commands/guide.ts` in its own content-hashed `cmd-guide-*.js` chunk and displays the
  wrapped text through the existing pager (`src/commands/pager.ts` is already in the core
  worker). The guide covers the terminal and line editor, paths/storage, every file and media
  command, editing tools, all IDE sections, the media player, the deterministic Summariser v3,
  Prompt Builder and Apply patch, checkpoints/backup/import/share, system/verify/BIOS/settings,
  saved builds, media commands, developer commands, keyboard shortcuts, limits and
  troubleshooting. `start`'s registry metadata and `help` point to it; the `start guide`
  interception runs before argument/file resolution so it takes no path. Pager search (`/`),
  scrolling, `q`/`Esc` and wrapping (capped at 100 columns) are covered by
  `tests/unit/guide.test.ts` and the new `files.spec.ts` E2E test (including the `open guide`
  alias). The guide chunk is 14.6 KB gzip against the 15 KB lazy-command budget; core worker is
  37.8 KB / 40 KB, index 126.5 KB / 130 KB, verify worker 18.3 KB / 20 KB and `index.html`
  5.3 KB / 8 KB. Unit suite 172 tests / 20 files; E2E suite 57 tests / 18 specs.

## Hex Analyser milestone 1: core API, tab, read-only grid, go-to and large-file scrolling

- **Scope:** milestone 1 of the Hex Analyser prompt only. Implemented: `TabOpenBinary` /
  `TabSaveBinary` core methods (`replaceContent` inside `guarded()` for save), a lazy
  `HexTab` tool implementing `ToolController`, the lazy `hex <file> [offset]` command, the
  `+` menu entry and `launch newtab hex analyser` aliases, an **Open in Hex Analyser** button
  in the IDE tree, the read-only virtualised grid, byte classes, 8/16/32 bytes per row,
  Go to and keyboard navigation, the file picker, opening a PC file in place, and a background
  SHA-256 worker. Editing, selection/copy-as, inspector, search, minimap, strings, scanner,
  carving, addresses, bookmarks, sessions/templates, disassembly, diff and the terminal
  `hexdump`/`strings`/`scan`/`entropy`/`carve` commands remain for later milestones and are
  not advertised as working.
- **API and registration:** `CoreApi.tabListFiles()` was added beyond the two prompt methods
  because the in-tab file picker must list every file under `/home/user`, including binary
  files that `tabListText`/`tabListMedia` intentionally omit. `tabOpenBinary` resolves only
  `/home/user/...` paths without `..`, `\` or NUL and returns the existing Blob with no copy;
  `tabSaveBinary` validates the path and `Blob` and goes through `guarded()` +
  `vfs.replaceContent`. `MainApi.openTab` gained an optional `TabOpenRequest` (`path`,
  `offset`) so `hex` and the IDE can hand a file/offset to the lazily loaded tab. The new tab
  is registered in `ToolTabKind`, `workspace.ts` (`TOOL_META`, panels, lazy `ensureTool` with
  the double-click check, menu/loops), `index.html` (menu item and `#tab-hex`), `launch.ts`,
  `registry.ts`, `guide.ts`, `tool.ts` and the IDE markup/controller. Note for the prompt's
  section 3: the registry path in this repository is `src/shell/registry.ts` (not
  `src/commands/registry.ts`); all other section 3 facts checked out.
- **Budgets:** added explicit gzip guards in `scripts/size-budget.mjs`:
  `cmd-hex-tab-*.js`, `hex.worker-*.js` and reserved `disasm.worker-*.js` are 15 KB each.
  Current sizes: `cmd-hex` 0.9 KB, `cmd-hex-tab` 7.1 KB, `hex.worker` 3.2 KB, core worker
  38.0 KB / 40 KB, index 126.7 KB / 130 KB, `cmd-tabs-core` 2.4 KB, `cmd-workspace` 3.2 KB,
  `cmd-guide` 14.9 KB / 15 KB (79-byte margin), `index.html` unchanged at 5.3 KB / 8 KB.
  `cmd-ide-core` stays 15.0 KB / 15 KB (no changes there).
- **Grid and memory:** `src/hex/source.ts` has `BlobSource` and a `PagedSource` using the
  existing `Lru` at 32 MB over 64 KB pages (in-flight reads deduplicated, failures not cached,
  `invalidate()` drops pages). `HexGrid` keeps only visible rows plus 4 overscan rows in a
  reused DOM pool; the scrollbar is a fixed 10,000,000 px proxy mapped with the prompt's
  `scrollToRow` formula (and inverse), while wheel and keyboard movement update the top row
  by exact rows and never use proportional mapping. Scroll/wheel/keyboard row changes are
  coalesced into one `requestAnimationFrame` update. Cells show `··` placeholders while a
  page loads and are cleared synchronously first; stale async results are dropped by a render
  token. Offset width starts at 8 hex digits and widens in pairs when the file needs it;
  `formatOffset` is uppercase; bytes are grouped in 8s and classed zero/erased/printable/
  whitespace/control/high with brightness and hue differences (plus cursor outline). The
  grid has no tall spacer: a 500 MB file is 32,768,000 rows at 16 bytes/row and the last byte
  is reachable by Ctrl+End and by dragging to the bottom.
- **Go to:** `src/hex/offset.ts` parses decimal, `0x` hex, decimal suffixes (`K`/`KB`/`KiB`,
  `M`, `G` and `B`), relative `+N`/`-N`, `end`, `end+N` and `end-N`; `end` is file length
  before clamping, so `end-16` is offset `length - 16` and `end` itself clamps to the last
  byte. Command-line offsets use the same parser; `clampOffset` maps any result to a valid
  byte (empty file -> 0). Toolbar displays the cursor in both hex and decimal.
- **Open from the computer / drops:** `From PC` and drops on the Hex tab open the `File` in
  place (not imported). Both check the existing `uploadsEnabled()` gate and show the
  `fileupload true` instructions when uploads are off. `upload-gate.ts` ignores events whose
  target is inside `#tab-hex` so the global drop-to-import handler does not copy the file.
- **SHA-256 worker:** `src/workers/hex.worker.ts` uses Comlink and streams 4 MB blob slices
  through the incremental `Sha256`, reporting progress at most once per 100 ms and checking
  cancellation between chunks. The tab cancels the active job when opening another file or
  closing, and ignores late results by file/job sequence; the worker is started from
  `requestIdleCallback` (150 ms fallback) so it never competes with the first grid paint. A
  worker error is reported and the next open restarts it; grid read errors are caught and
  shown in the status bar without caching a bad page.
- **Tests:** new `tests/unit/hex-core.test.ts` (10 tests: BlobSource/PagedSource including
  eviction, failures and invalidation; offset parsing/clamping; byte classes/offset widths/
  500 MB scroll maths; tabs-core file listing/open/save/validation). New
  `tests/e2e/hex.spec.ts` (4 tests: hex command/grid/go-to/keyboard/8-16-32 BPR/picker/offset
  arg; PC file gate and in-place opening, empty and one-byte files; 500 MB drop open with
  last byte and 256 MB jump; `+` menu/help). Updated `launch.test.ts`, `guide.test.ts`,
  `tabs.spec.ts` (4 menu items, hex launch, new error text), and the binary IDE test now
  opens the file through **Open in Hex Analyser** and checks the PNG bytes. Unit suite:
  **182 tests / 21 files**. E2E suite: **61 tests / 19 specs** (full run recorded below).
  Measured on this machine (AMD Ryzen 7 8745HS, 8 cores / 16 threads, 32 GB RAM, Windows) with
  headless Chrome 159 (Playwright): opening a synthetic 500 MB in-memory Blob (repeated 1 MB
  chunk, dropped on the Hex tab) showed first rows in 210–325 ms across runs (target under
  300 ms; synthetic Blob materialisation varies), the drop handler itself took 3.6–5.5 ms
  after the row-pool reuse change, no application longtask over 50 ms was observed in the
  final run, jumping to 256 MB took 38.8–52.9 ms, and Ctrl+End reached offset `0x1F3FFFFF`
  with the trailing `DE AD BE EF` bytes visible. The full E2E suite was **61/61 passing in
  8.7 minutes** on the final run. These are measurements, not guarantees; a real
  OPFS-backed 500 MB import was not timed.
- **Not done / not measured:** first rows target on real OPFS storage, scroll frame timing
  distribution, and 1 GB memory delta were not measured; they stay open for the next pass.
  No version bump (still 1.0.16), no new saved build entry.

## Hex Analyser milestone 2: selection, copy-as, inspector/transforms and chunk-safe search

- **Selection:** `HexGrid` stores a selection anchor plus the cursor, so a selection is an
  inclusive byte range (`selection` getter). Click/drag selects, Shift+click extends,
  Shift+arrows/PgUp/PgDn/Home/End extend, plain movement clears, and Escape clears. Selected
  cells get `.hx-sel` on both hex and text columns; Tab toggles `data-column` between hex and
  text focus. Alt+Left/Alt+Right walk a bounded jump history (go-to and search/find matches
  record positions); `goToOffset`/`selectRange` reset selection appropriately. Toolbar shows
  the exact range and byte count.
- **Copy-as (`src/hex/copyas.ts`):** Hex (`DE AD BE EF`), Plain (`deadbeef`), C array
  (`const uint8_t data[N] = { ... };`), Python bytes (`b"\\x.."`), Base64 and UTF-8 Text.
  Clipboard writes use `navigator.clipboard.writeText` with a legacy textarea/execCommand
  fallback. Selections over 1 MB are not placed on the clipboard; `copyAsBlob` streams the
  range in 48 KB chunks (multiple of 12 for C lines and 3 for Base64) into a Blob and the tab
  downloads `hex-<start>-<end>.<ext>` instead, with a status message. Ctrl+C copies the
  selection, or the cursor byte when nothing is selected, in the selected format.
- **Inspector (`src/ui/hex/inspector.ts`, lazy `cmd-inspector-*.js` chunk):** right-side
  resizable panel; divider drag updates width live and persists `xzvac:hex:inspectorWidth`
  clamp 220-640 px; `I` or the toolbar button collapses it. Values at the cursor are bounds-
  checked `src/hex/decode.ts` functions: u8/i8, u16/i16, u24/i24, u32/i32, u64/i64 BigInt,
  f16 (manual IEEE half), f32/f64, bits, Unix 32/64, Windows FILETIME, DOS packed time/date
  (time then date, little-endian), UTF-8 and UTF-16 LE/BE previews, IPv4, MAC, ULEB128 and
  SLEB128. Missing types render `—`; implausible dates show the raw number and
  `(implausible date)`. Little/Big endian toggle persists `xzvac:hex:endian`. Clicking a
  value copies its raw value text. Unsupported negatives for number search are rejected;
  dates follow the prompt's "honest raw number" rule.
- **Transform preview (`src/hex/transform.ts`):** steps chain in order over the first 64 KB
  of the selection without touching the file; edit controls add, move Up/Dn, remove and
  clear. Ops: XOR (one byte 0xNN/decimal or any other non-empty text as a repeating UTF-8
  key), add/subtract byte, NOT, ROL/ROR 1-7, nibble swap, 16/32-bit byte swaps (incomplete
  tail groups unchanged), ROT13, ROT47, Base64 decode (whitespace ignored). The preview
  displays up to 4 KB of output with hex + text columns and says when it is capped;
  applying is on the first 64 KB as required. The XOR finder tries all 256 single-byte keys
  over up to 4 KB, scores printable/letter/digit/space output and shows the top five with
  the explicit "Guess only ... does not prove the key" label; clicking a row adds that XOR
  step.
- **Search (`src/hex/search.ts` + worker):** compiled patterns cover Hex (bytes, `??`,
  nibble wildcards like `4?`/`?F`, masked bytes, contiguous or spaced hex, optional `0x`
  prefix, max 4096 pattern bytes), Text (ASCII/UTF-8/UTF-16 LE/BE, optional ASCII A-Z case
  folding) and Numbers (u16/u32/u64 in LE/BE, decimal or 0x, range-checked with BigInt).
  Exact patterns use Boyer-Moore-Horspool (`findAll` exported with the prompt's signature).
  Wildcard patterns find the longest fixed run with BMH and validate the mask around each
  anchor hit; all-wildcard patterns scan every start. UTF-16 case folding builds parity-
  aligned folded buffers so odd-aligned matches work too. `searchSource` streams chunks
  (2 MB in the worker) with overlap `patternLength - 1`, which makes the first possible start
  in each next buffer exactly the next unsearched start: boundary matches are found once and
  only once (unit-tested against brute force for every small chunk size plus a 2 MB Blob
  boundary case). Matches cap at 10,000 with `truncated`; cancellation is checked between
  chunks and via the worker's shared cancelled-job set; progress is throttled to 100 ms (at
  most 10/s) and a jobId is unique across hash and search. UI: Ctrl+F/Find bar, mode/encoding/
  case/number-size/endian controls, Find/Cancel/Prev/Next, count `i / N+`, progress text,
  F3/Shift+F3, result selection highlighting, and clear messages for invalid patterns and
  no matches. Match ticks on the minimap are deferred to milestone 3 (no minimap yet).
  Search is read-only; replace is deferred to editing (milestone 5).
- **High contrast:** toolbar Contrast toggle adds `.hx-contrast` for brighter byte classes
  and a white cursor (persisted `xzvac:hex:contrast`), alongside the existing brightness/hue
  differences so colour is never the only cue.
- **Budgets and guide split:** added explicit 15 KB guards for `cmd-inspector-*.js` and
  `cmd-hex-guide-*.js` (generic `cmd-*` already matched the inspector, kept explicit for
  clarity). The detailed Hex guide grew enough that keeping it in `cmd-guide` would have
  broken the 15 KB budget, so (as prompt section 3.4 allows) section 15 now lives in
  `src/commands/hex-guide.ts` loaded alongside `guide.ts` by `start guide`; the main guide
  stays 14.6 KB and the hex guide is 1.8 KB. Current sizes: `cmd-hex-tab` 11.7 KB,
  `cmd-inspector` 6.0 KB, `hex.worker` 5.4 KB (up from 3.2 KB for search), core worker
  38.0 KB / 40 KB, index 126.7 KB / 130 KB, `index.html` 5.3 KB / 8 KB, `cmd-ide-core`
  15.0 KB / 15 KB unchanged.
- **Tests:** new `tests/unit/hex-search.test.ts` (11 tests: pattern parsing, BMH overlaps/
  limit, boundary exact/wildcard/all-wildcard chunk-size matrix vs brute force, no-match/
  tiny/limit/cancel/progress, ASCII/UTF-8/UTF-16 LE+BE case modes, numbers both endians,
  2 MB Blob boundary) and `tests/unit/hex-inspect.test.ts` (8 tests: all copy formats and
  chunked export equality, every decoder/bounds/date/LEB edge, every transform/chaining/
  validation, XOR ranking). Unit suite: **201 tests / 23 files**. New E2E in
  `tests/e2e/hex.spec.ts`: selection/copy-as with mocked clipboard + inspector values/
  endian/click-copy + transform add/reorder/remove/clear + XOR guess; 2 MB chunk-boundary
  Hex search + wildcard + Text + Number + invalid/no-match + >1 MB download export; 100 MB
  worker search timing. E2E suite: **64 tests / 19 specs**, full run **64/64 passing in
  9.5 minutes**. Measured on the same AMD Ryzen 7 8745HS / 32 GB / headless Chrome 159
  machine: synthetic 500 MB open first rows **143.5 ms** in the final run (143–325 ms across
  runs), drop handler **3.7–5.5 ms**, no app longtask over 50 ms; jump to 256 MB **37.8 ms**
  (range 31.6–52.9 ms); 100 MB zero-file search **264.9 ms** final (260.9–264.9 ms runs,
  target under 2 s) with no longtask over 50 ms. No version bump; still 1.0.16.
- **Not done in this milestone:** minimap/entropy and match ticks, editing/save/undo/patch,
  strings, signatures/carving, addresses, bookmarks/sessions/templates, disassembly, diff and
  terminal hex commands remain for later milestones. OPFS-backed 500 MB timing and 1 GB
  memory delta are still unmeasured; scroll-frame distribution was not measured.

## Hex Analyser milestone 3: entropy/byte-class minimap and Strings drawer

- **Entropy map (`src/hex/entropy.ts`):** `entropy()` is the prompt's Shannon
  formula; `entropyLabel()` implements the honest bands exactly (<1 padding or very
  repetitive; 1–5 structured data or text; 5–7.2 often machine code; >7.2 compressed
  or encrypted, with the UI wording never claiming which). Windows are 4096 bytes by
  default and clamped to at least 1024; a partial tail window is measured on its actual
  bytes. Windows are aggregated into at most 1024 bins (`bins = min(windows, 1024)`),
  each holding a running mean, maximum and six byte-class totals plus `binWindows`.
  Byte classes are exclusive: zero (`00`), erased (`FF`), printable (`20–7E`), whitespace
  (`09 0A 0D`), control (other `01–1F` plus `7F`), high (`80–FE`). An early test caught
  zero being counted in both zero and control; the control loop now starts at `01`.
  `computeEntropyMap` streams aligned chunks (2 MB in the worker), reports progress and
  publishes partial map snapshots at most once per 100 ms plus a final snapshot; a
  cancelled scan returns its partial map with `cancelled: true`. Random 4 KB windows
  measure above 7.2 bits/byte (unit test), plain zeros 0.
- **Minimap (`src/ui/hex/minimap.ts` + CSS):** 46 px canvas strip right of the grid,
  device-pixel-ratio aware and resized by ResizeObserver. Modes: Entropy mean, Entropy
  max (so small islands are not hidden by averaging), Byte class (dominant class per
  row). A separate `xzvac-hex-map` worker instance (same `hex.worker.ts` module/bundle)
  runs the entropy job so map scanning never blocks interactive search/strings/hash
  jobs; it starts 150 ms after a file opens and is cancelled on file change/shutdown.
  The canvas colours are distinct in hue and brightness; hover updates `title` with the
  exact bits/byte, window size, scan state, honest label, or dominant class name and
  percentage. Click/drag seeks proportionally; the visible-region box is an HTML
  overlay updated from the grid's `onView` range. Map jobs carry a run sequence, file
  sequence and unique job id, so late partial maps are ignored. Search results now draw
  bright ticks on the left edge of the map (`setMatches`, max 10,000) as the deferred
  milestone-2 match-tick requirement; observability datasets (`data-computed`,
  `data-windows`, `data-bins`, `data-matches`) are exposed on the map wrapper.
- **Strings scanner (`src/hex/strings.ts`):** stateful streaming scanner, so arbitrary
  chunk boundaries (unit-tested down to 1-byte reads) emit each run once and whole.
  ASCII/UTF-8 shares one run with pending UTF-8 validation (lead/second-byte constraints,
  invalid or non-printable sequences end the run); pure-ASCII runs are encoding `ascii`,
  runs containing a valid printable multi-byte sequence are `utf8`. UTF-16 LE/BE uses a
  zero-interleaved printable-ASCII heuristic (`XX 00` for LE, `00 XX` for BE) to avoid
  turning ordinary ASCII text into bogus CJK pairs; it recognises ASCII-range wide
  characters, not arbitrary non-ASCII UTF-16 text, which is documented as a limitation
  rather than claimed as full Unicode wide-string detection. Runs are capped at 4096
  characters (`truncated: true`, full byte length kept, the rest of the run consumed
  without extra records); minimum length defaults to 4 and is adjustable 1–4096 in the
  UI; results cap at 100,000 (`truncated` when stopped). Records carry offset, byte
  length, encoding, category, text, truncated; sorted by offset. Categories (priority
  order): secret, crypto, URL/IP, path, boot log, config key, version, other.
- **Strings drawer (`src/ui/hex/drawer.ts`, lazy `cmd-drawer-*.js`):** opened by the
  toolbar **Strings** button or `D`; resizable by dragging its top divider (persisted
  140–700 px, clamped to the viewport), `x`/D closes. On open/new file it scans
  automatically; Rescan button, adjustable min length, progress and Cancel (partial
  results kept, late progress callbacks ignored once not scanning). Columns: Offset,
  Address (shown as `—` until milestone 6 maps addresses), Length, Encoding, Category,
  Text. 100 rows per page with Prev/Next. Category/encoding/text filters run locally;
  regex filter is debounced 200 ms and runs in a disposable `regex.worker.ts` instance
  extended with `kind: 'texts'` (`indices` response, maxMatches), killed after a
  3-second limit with a clear "Regex took too long and was stopped." message. Possible
  secrets are masked in the DOM until the reveal button is clicked; clicking a row
  jumps/selects the string in the grid. Export text or CSV exports the current filtered
  set; `csvCell` prefixes cells starting with `=`, `+`, `-` or `@` with `'` and escapes
  quotes/commas/newlines. Text/CSV mark long runs with `… [cut]`. All file-derived text
  is rendered via `textContent`.
- **Budget work:** splitting `copyAs` into on-demand import (`cmd-copyas-*.js`, 1.0 KB)
  freed room in the hot hex tab; added explicit 15 KB guard for `cmd-drawer-*.js`.
  Current sizes: `cmd-hex-tab` 14.3 KB (+2.4 KB CSS), `cmd-drawer` 4.1 KB,
  `cmd-inspector` 6.0 KB, `cmd-copyas` 1.0 KB, `cmd-hex-guide` 2.6 KB, `hex.worker`
  8.2 KB, core worker 38.0 KB / 40 KB, index 126.7 KB / 130 KB, `cmd-guide` 14.6 KB /
  15 KB, `index.html` 5.3 KB / 8 KB. No version bump; still 1.0.16.
- **Tests and measurements:** new `tests/unit/hex-entropy.test.ts` (6 tests: entropy
  values, label boundaries, random-4 KB high/zeros low, bin aggregation/partial map,
  min window clamping and all six classes, progressive/cancelled maps) and
  `tests/unit/hex-strings.test.ts` (8: category examples, encodings/columns,
  every-small-chunk equality, 4096-char cut/min length/cap, invalid UTF-8/odd UTF-16
  tails/cancel/empty, progress, CSV formula/escaping, text/CSV export). Unit suite:
  **215 tests / 25 files**. E2E suite: **66 tests / 19 specs**, full run **66/66 passing
  in 9.8 minutes** (added minimap mean/max/class hover and click/drag seek, and Strings
  drawer scan/mask/reveal/filters/regex errors/timeout/export/rescan/D). Measured on
  the same AMD Ryzen 7 8745HS / 32 GB / headless Chrome 159 machine: synthetic 500 MB
  open first rows **146.4 ms**, drop handler **13.5 ms**, no app longtask over 50 ms,
  jump to 256 MB **28.3 ms**; synthetic 100 MB entropy map **444.4 ms** for 25,600
  windows / 1,024 bins (target under 3 s; previous focused run 480.4 ms); 100 MB zero-file
  search **330.4 ms** final (252.8–330.4 ms across recent runs, target under 2 s) with
  no longtask over 50 ms. Strings scan speed on multi-hundred-MB files was not measured.
- **Not done in this milestone:** findings/signature scanner and carving (so the
  minimap's Findings mode and the drawer's Findings tab wait for milestone 4),
  editing/save/undo/patch, addresses, bookmarks/sessions/templates, disassembly, diff,
  terminal hex commands, and the still-unmeasured OPFS-backed 500 MB timing, scroll-frame
  distribution and 1 GB memory delta.

## Hex Analyser milestone 4: Tier 1 signature scanner, carving and Findings UI

- **Signature model (`src/hex/signatures/types.ts`):** `Signature` has `id`, `magic`,
  `magicOffset`, `headerBytes`, `validate(header, offset, fileLength)` and optional
  `fields(header)` (named byte ranges) and `verifyData(source, finding, header, ctx)`.
  `Finding` keeps the prompt shape (`offset`, `length?`, `type`, `confidence`, `reasons`,
  `meta`) and adds optional `fields` and `headerLength` for shading. Validators return
  `high` when checksums/several fields agree, `medium` when plausible but truncated,
  `low` for magic-only/weak evidence and `null` for structurally impossible headers.
- **Tier 1 parsers (`src/hex/signatures/`):** one file per format. `uimage.ts` checks the
  64-byte big-endian header, header CRC32 with bytes 4–7 zeroed on a copy (a Node
  `Buffer.slice` view bug was caught and fixed by the unit test), data CRC32 streamed in
  1 MB chunks and declared size; bad data CRC downgrades to `medium`. `squashfs.ts`
  parses little-endian 4.0 (version, block log 12–20 vs block size, known compressor,
  `bytes_used`), reports truncation as `medium`, older major versions as low
  "version not parsed" without reading v4 fields, and the big-endian `sqsh` magic as a
  named low finding. `elf.ts` covers 32/64-bit and both endiannesses, requires
  ident version 1, checks program/section table offsets and reports truncated tables as
  `medium`. `pe.ts` checks `MZ`, `e_lfanew`, `PE\0\0`, optional header magic and section
  count/size. `gzip.ts` checks reserved flag bits zero. `xz.ts` checks stream flags and
  the header CRC32. `zip.ts` validates the local header name length; `verifyData` scans
  for the EOCD, walks the central directory, validates the first local header name and
  groups all entries into one archive finding with the full archive length, dropping
  later local-header hits and downgrading to low when no matching end record exists.
  `pem.ts` accepts only `-----BEGIN <label>-----` labels, classifies certificate/public/
  private types and scans for the matching `-----END <label>-----` (sets length to the
  end of that marker; low when missing). `dtb.ts` checks big-endian totalsize, offsets and
  sizes; truncation is `medium`.
- **Streaming scanner (`src/hex/signatures/scan.ts`, worker method `signatures`):**
  magic bytes are matched by first byte across 2 MB chunks with a carry overlap of
  `max(magicOffset + magic.length) - 1`; each hit re-reads its header from the
  `ByteSource`, runs the validator, attaches `fields`, and calls `verifyData` where
  present. Alignment supports any/4/16/256/4096 (start offset modulo alignment),
  results cap at 10,000 with `truncated: true`, Cancel keeps partial results, progress is
  reported per chunk, and findings sort by offset, length descending, type. `hex.worker`
  exposes it through `signatures(blob, jobId, { align }, onProgress)` and stays at
  14.2 KB / 15 KB.
- **Findings drawer (`src/ui/hex/drawer.ts`, now lazy 6.9 KB):** the existing Strings
  drawer became a tabbed drawer (Findings | Strings); `D` toggles it and remembers the
  last tab. Findings controls: Scan/Cancel, alignment select, **Low confidence**
  checkbox (off by default; low findings are still collected and exported), sort
  (offset/size/type/confidence), filter text, status, Prev/Next pagination (100 rows),
  Copy details, Carve, Export JSON and Export CSV. Columns: Offset, End, Size, Type,
  Confidence, Details; nested findings are indented with a `? ` prefix from a parent map
  (containing byte range). Rows are built with `textContent` only. `findingsToJson`
  exports the full finding list; CSV uses the same formula-safe `csvCell` and header
  `offset,end,size,type,confidence,details,meta`.
- **Grid annotations (`src/ui/hex/grid.ts`):** `setAnnotations([{start, end, label,
  shade}])` shades header byte cells (alternating `hx-field-1/2`), and hovering a shaded
  byte sets the grid `title` to the field label (for example `data size`). Row click in
  the Findings drawer jumps to the finding, selects its header (`headerLength`, clamped
  to the file) and applies its named fields as annotations.
- **Carving (`src/hex/signatures/carve.ts`):** Carve downloads `blob.slice(offset,
  offset + length)` byte for byte as soon as a length is known. Unknown lengths (ELF, PE,
  gzip, XZ) open a prompt asking for an end offset, seeded with the next finding's
  offset (or file length), and accept decimal, `0x` hex, `+N`, `end` and `end-N`;
  Cancel or an invalid/out-of-range answer changes nothing. `carveName`
  strips control characters, path separators and shell-hostile characters, collapses
  `..`, trims trailing dots/spaces, caps at 80 characters and appends `.bin` when there
  is no extension; it never lets header text choose a folder. Carving to the XZvac VFS
  is left for the terminal `carve` command in a later milestone.
- **Minimap Findings mode (`src/ui/hex/minimap.ts` + CSS):** `MapMode` gains `findings`;
  the mode draws one coloured block per visible finding (colour by type family) and
  exposes hover text with type, range and confidence. It receives the currently visible
  (low-filtered) findings via `setFindings`, stores the count in `data-findings`, and
  keeps the existing entropy/class modes. The minimap was split into its own lazy chunk
  (`cmd-minimap-*.js`, 2.6 KB) using the same load-queue pattern as the Inspector so the
  hot hex tab stayed inside 15 KB.
- **Budget work and sizes:** `cmd-hex-tab` 13.8 KB (+2.6 KB CSS), `cmd-minimap` 2.6 KB,
  `cmd-drawer` 6.9 KB, `cmd-inspector` 6.0 KB, `cmd-copyas` 1.0 KB, `cmd-hex-guide`
  3.3 KB, `hex.worker` 14.2 KB / 15 KB, core worker 38.0 KB / 40 KB, index 126.7 KB /
  130 KB, `cmd-guide` 14.6 KB / 15 KB, `index.html` 5.3 KB / 8 KB. No budget was raised
  and the version stays 1.0.16.
- **Tests:** new `tests/unit/hex-signatures.test.ts` (14 tests): each Tier 1 validator
  with valid, truncated, corrupted-checksum/noise cases; 10,000 fuzz inputs per parser
  (random bytes, magic-injected and mutated valid headers) asserting no throw and valid
  finding shapes; chunk-boundary equality at 1/2/3/5/17/64/1024-byte chunks, alignment,
  progress, 10,000-limit truncation, cancellation, ZIP grouping, JSON/CSV/Copy details,
  carve byte equality and name sanitisation. Unit suite: **229 tests / 26 files**.
  `tests/e2e/hex.spec.ts` adds one milestone test covering scan of uImage/SquashFS/DTB/
  PEM/ELF plus low-confidence gzip, low hiding, filter/sort, alignment rescan, row jump
  and field shading, `data size` hover, Copy details, byte-exact carve,
  unknown-length carve prompt, JSON/CSV export and Findings minimap blocks/hover.
- **Measurements:** synthetic 100 MB signature scan in the unit runtime took **1.08 s**
  with one high-confidence embedded ELF and no false highs (Node Vitest, same machine,
  default 2 MB chunks). E2E suite: **67 tests / 19 specs**. After the table-class fix, the
  full run passed **66/67 in 18.2 minutes**; the one failure was a 45-second page-boot
  timeout in the unrelated `system.spec.ts` report test, which passed standalone in
  14.1 s. Two further full-suite attempts stalled inside the Playwright runner (after 64
  and 27 passing tests) with no assertion failures; the tests after and at those points
  passed standalone, so every one of the 67 tests has passed in post-fix runs, but no
  single uninterrupted 67/67 run completed.
- **Not done in this milestone:** Tier 2 formats, carving into the XZvac file system,
  terminal `scan`/`carve` commands, bookmarks, editing/save, addresses, disassembly,
  diff, and the still-unmeasured OPFS-backed 500 MB/1 GB memory checks.

## Hex Analyser milestones 5-6: editing, saving, addresses, bookmarks, templates, sessions

- **Editing model (`src/hex/piece-table.ts`):** the open file is the original `Blob`;
  edits live in a piece table over that original, so the whole file is never copied into
  memory. Overwrite (same length), insert, delete and fill are supported. Undo/redo is
  unlimited within a 64 MB undo budget (`DEFAULT_UNDO_BUDGET`); when the budget is
  exceeded the oldest commands are dropped while the newest edit is kept. Each byte edit
  stores only the removed/inserted pieces, so undo/redo never copies the file. `toBlob`
  builds the new content as a `Blob` of original slices plus added pieces. Unit tests in
  `tests/unit/hex-edit.test.ts` include 1,000 random edits with full undo/redo equality
  against a reference byte array.
- **Lazy Tools panel (`src/ui/hex/tools.ts`, `tools-types.ts`):** all M5/M6 UI lives in
  its own chunk, split by a `vite.config.ts` `SPLIT_GROUPS` entry (`xz-hex-tools`,
  `includeDependenciesRecursively: false`) so the hot `cmd-hex-tab` chunk stays under its
  15 KB gzip budget. `tools.ts` is loaded on the first Edit-mode toggle, Tools click,
  `@address` go-to or Ctrl+S; it appends the file-status line, Save button and Bookmark
  button into the toolbar and the Replace controls into the find bar at construction.
  The full chunk measures 53.4 KB raw / 13.9 KB gzip and is outside the `cmd-*` budget.
- **Deliberate editing:** files open read-only. The toolbar badge (`Read-only`) is a
  button that toggles Edit mode; typing in the grid is ignored while read-only. Edits
  stay in memory and modified bytes get `.hx-mod` highlighting. Length changes are shown
  in the size display as `(was N)`. Start of a file edited in place never touches the
  original until Save over.
- **Firmware warning:** insert/delete confirms first when the file name looks like a
  firmware/executable image (`.bin`, `.fw`, `.rom`, `.img`, `.uf2`, `.hex`) or an
  address map / Cortex-M suggestion was detected, because shifting bytes invalidates
  later offsets. Overwrite and fill never shift and do not warn.
- **Saving:** Save defaults to Save as with a suggested `<name>.edited.<ext>` name,
  writes a new file in XZvac through the new `tabSaveBinaryAs` shell API
  (`protocol.ts`, `tabs-core.ts`, `core.worker.ts`) and keeps the original untouched.
  Save over is an explicit button, asks with `window.confirm`, and replaces the open
  XZvac file through the existing `tabSaveBinary` path (guarded `replaceContent`).
  Both check `navigator.storage.estimate()` for free space before writing. On any
  failure the original is untouched and the edits stay in the piece table. After a
  successful save the saved Blob becomes the new baseline and the table is reset, so
  the tab continues from the saved copy. Ctrl+S runs Save as.
- **Close guard:** closing the tab or opening another file with unsaved edits asks via
  `window.confirm` (`requestClose` / `confirmDiscard`); cancelling keeps the tab, edits
  and current file. The open file is re-checked against XZvac on window focus and
  visibility change: if deleted, a status line says "Deleted in XZvac while open; this
  copy is still readable. Use Save as to keep your edits."; if its size changed, a
  "Changed in XZvac" status suggests reopening. Worker errors (map, search, regex) are
  reported in status/messages without disturbing the open file; all editing/saving into
  XZvac is local, so it works offline.
- **Patches (`src/hex/patch.ts`):** JSON format `xzvac-hex-patch` version 1 stores
  `fileSize`, `resultSize` and hunks `{offset, old, new}` with hex byte strings
  (supporting both the compact and verbose field names on import). Export writes one
  hunk per modified range relative to the original. Apply verifies every hunk's old
  bytes first against the current table; on any mismatch **nothing is changed**, and
  the message says so. The whole apply is a single undo step.
- **Inspector edit mode (`src/ui/hex/inspector.ts`):** when edit mode is on, the
  Inspector shows clickable bit buttons for the cursor byte and rows for u8/i8, u16/i16,
  u32/i32 with endianness from the endian toggle. Writes validate range first
  (`<type> must be from <min> to <max>.`); out-of-range or non-numeric input changes
  nothing. Writes go through the same `writeBytes` piece-table path and are undoable.
- **Search replace (`tools.ts` + findbar):** Replace is only shown in edit mode. It uses
  the current search matches; same-length replacement is the default and the preview
  states the match count and that length is unchanged. A Length checkbox opts into
  changing length (warned/confirmed); Replace replaces one match, Replace all replaces
  every match as one undo step. Preview updates as the replacement or match set changes.
- **Address maps (`src/hex/address.ts`):** mapping comes from ELF program headers
  (PT_LOAD segments in file order, fallback to allocated sections), PE image base plus
  sections, or a manual base typed by the user (linear over the whole file). Unmapped
  bytes show an em dash, never an invented address. Go to accepts `@0x...` addresses
  and reports an address not mapped to the file without moving the cursor. Labelled
  presets (STM32 flash `0x08000000`, etc.) are common bases, not detections; a manual
  base takes precedence and does not silently fall back to the header map; Clear manual
  base returns to the detected map. The address column is opt-in (`Show address column`,
  persisted in `localStorage` as `xzvac:hex:showAddress`) and appears in the grid as
  well as the Address column in the Strings and Findings tables; the drawer uses the
  active map formatter.
- **Cortex-M suggestion:** `suggestCortexM` inspects the first 8 bytes (initial SP in
  RAM, reset vector with Thumb bit), file length and existing manual base; it returns
  reasons and a labelled base candidate. The Tools Address panel shows the reasons, says
  nothing has been applied, and only the explicit "Use suggested base" button applies
  it. It is never auto-applied.
- **Bookmarks (`src/hex/bookmarks.ts`):** range (`offset`, `length`), name, note and one
  of six colours; limits 5,000 bookmarks, 120-char name, 2,000-char note. Ctrl+B
  bookmarks the selection (or cursor byte); the Findings drawer's Bookmark button adds
  the current finding range. The Tools Bookmarks panel lists them with swatch, range,
  note, Jump and Delete; adding from the panel uses the selection or cursor. Bookmarks
  are reset on file change and stored in session files.
- **Structure templates (`src/hex/templates.ts`):** strict JSON `{name, endian,
  fields:[{name, type, length?}]}`; only types u8/i8/u16/i16/u24/i24/u32/i32/u64/i64/
  f32/f64/bytes/string with explicit lengths for bytes/string; unknown keys, expressions
  and code are rejected (`parseTemplate`). Limits: 256 fields, 64 KB per field, 1 MB
  total, 100 templates. Applying at an offset (or the cursor when blank) validates the
  offset, shades named fields in the grid, and shows a field/type/offset/size/value
  table. Fields running past the end of the file show an em dash and a "Some fields run
  past the end of the file" status instead of inventing bytes. Templates are reset on
  file change and stored in session files.
- **Sessions (`src/hex/session.ts`):** ordinary JSON files in XZvac named
  `<file>.hexsession.json` (format `xzvac-hex-session`, version 1). They store the
  file's SHA-256 and size, bookmarks, notes, base address, architecture, templates and
  findings, and never file bytes, strings or extracted text. Saving uses
  `tabListFiles` + `tabWriteText` (overwrites an existing same-named session,
  `create` is false). The Session panel lists sessions in XZvac, loads one, and checks
  the open file's size and SHA-256: on mismatch it shows a visible warning banner
  (`Warning: file mismatch...`) and status while still restoring bookmarks, templates,
  notes, base address and architecture. A changed archive/base shows the Manual base
  state; loading a session resets stale preset text and warning state.
- **Budget work and sizes:** `cmd-hex-tab` 14.4 KB / 15 KB, `xz-hex-tools` 13.9 KB
  gzip (53.4 KB raw, lazy and outside the `cmd-*` budget), `cmd-drawer` 7.1 KB,
  `cmd-inspector` 6.8 KB, `cmd-minimap` 2.6 KB, `cmd-copyas` 1.0 KB, `cmd-hex-guide`
  4.5 KB, `hex.worker` 14.2 KB / 15 KB, core worker 38.0 KB / 40 KB, index 126.7 KB /
  130 KB, `verify.worker` 18.3 KB / 20 KB, `cmd-ide-core` 15.0 KB / 15 KB,
  `cmd-guide` 14.6 KB / 15 KB, `index.html` 5.3 KB / 8 KB. No budget was raised and
  the version stays 1.0.16.
- **Tests:** unit suite **278 tests / 28 files**, adding `tests/unit/hex-edit.test.ts`
  (piece-table overwrite/insert/remove/fill/undo/redo/budget, randomized 1,000-edit
  equivalence, patch export/parse/apply verification with mismatch atomicity) and
  `tests/unit/hex-session.test.ts` (ELF/PE/manual address maps, unmapped gaps, preset
  labels, `@address` go-to, Cortex-M suggestion cases, template parsing strictness and
  application/truncation, bookmark validation/colour/limits, session serialization/
  parsing/mismatch/does-not-contain-file-content). E2E: `tests/e2e/hex.spec.ts` adds
  two tests (12 total in the file, 69 total in 19 specs) covering read-only typing,
  deliberate edit mode, nibble undo/redo, overwrite/insert with firmware warning and
  length label, patch apply/mismatch/export, Inspector bits/value/range error, replace
  preview/all, Save as/Save over hash verification, unsaved close guard and
  deleted-in-XZvac status; and ELF address mapping, address column, `@address` go-to,
  gap em dash, preset/manual/clear, Findings bookmark action, Cortex-M suggestion not
  auto-applied, Strings address column, Ctrl+B bookmarks with name/note/colour/jump/
  delete, strict templates with rejection and application/overflow, session save/load
  via XZvac without file content and mismatch warning against a different file.
  Targeted run: 2 passed (36.3 s). Full `hex.spec.ts`: 12 passed (1.9 min).
- **Not done in this batch:** disassembly, diff view, terminal `hexdump`/`strings`/
  `scan`/`entropy`/`carve` commands, Tier 2 formats, and the full non-hex E2E suite was
  not rerun in this batch (shell API additions are additive; hex spec was rerun).

## Hex Analyser milestones 7-8: disassembly and binary diff

- **Vendored Capstone (`src/hex/disasm/vendor/`):** pinned `@alexaltea/capstone-js`
  **5.0.9** (Capstone core `cs_version()` 1280 / Capstone 5) with its BSD-3-Clause
  `LICENSE` and `NOTICE.md`. The npm build's ES module glue (`capstone.js`, 331 KB),
  `capstone.wasm` (3,299,566 bytes, SHA-256
  `2e71bc203418c273c10c9f21fece3a000a616c96810839dc83eda4c5ca86bf2e`) and licence
  are committed locally; no CDN or runtime network request is used. Local vendor
  edits are limited to removing the Node-only file branch and CommonJS footer and
  appending `export default MCapstone;`; the app always supplies `wasmBinary`.
  The build contains ARM, AArch64, MIPS, x86, PowerPC, RISC-V and more; the needed
  architectures are all present. Capstone is loaded only by
  `disasm.worker.ts` on its first decode request, through a lazy dynamic import
  (`xz-capstone-*.js` 83.3 KB gzip) plus the emitted `capstone-*.wasm` asset
  (3.2 MB raw / 976 KB gzip). Both are precached by the service worker, so
  disassembly works offline once installed.
- **Disassembly architectures and modes (`src/hex/disasm/types.ts`):** ARM (A32),
  Thumb (T32), AArch64, MIPS32/64 little- and big-endian, RISC-V 32/64, x86,
  x86-64, PowerPC 32/64 big-endian. The selector always shows the label, bit
  width and endianness alongside the page.
- **Header pre-selection (`src/hex/disasm/detect.ts`):** ELF headers map e_machine
  (+ class, endianness and entry Thumb bit for ARM) to an architecture; PE maps
  the COFF machine field; uImage maps `ih_arch`. Detection returns provenance
  reasons shown in the UI and can always be overridden. Files with no recognised
  header leave the selector on "Choose architecture..." and require an explicit
  choice instead of guessing; this avoids silently showing convincing nonsense.
- **Decoding engine (`src/hex/disasm/engine.ts`):** injects the Capstone module
  for unit testing/worker reuse and calls `disasm_iter` on the requested slice.
  Undecodable bytes become `.byte` rows (one per byte) and decoding resumes after
  the architecture's instruction width (1 x86, 2 Thumb, 4 fixed-width) so it
  never stops at the first bad byte. The worker caps at 20,000 instructions per
  request. Direct branch/call targets are parsed from operands into `target`;
  indirect/register/memory branches are ignored. A warning is shown when at
  least 8 bytes fail and failed/decoded bytes is at least 25%. Unit tests
  compared all 13 architecture fixtures byte-for-byte against native Python
  Capstone 5.0.7/core `cs_version` 1280 (same core version as the JS build) and
  matched every address, size, byte sequence, mnemonic and operand; 10,000
  random headers and 10,000 random decode slices (all architectures, cap 32)
  were fuzzed without throw or hang.
- **Disassembly UI (`src/ui/hex/disasm.ts`):** the Disasm page is a lazy tab in
  the existing Tools panel (opened by the Disasm tab or the Disasm bar button),
  which keeps `cmd-hex-tab` inside its 15 KB gzip budget; `cmd-disasm` is 5.2 KB
  and `disasm.worker` 3.5 KB. It auto-selects the selection or 4 KB from the
  cursor, shows Offset/Address/Bytes/Mnemonic/Operands, extends by another 4 KB
  when the list is scrolled near the bottom (up to 50,000 rows), loads more
  preserving the slice's address mapping (requests clamp to the mapped segment
  when an ELF/PE/manual map exists), and uses the Tools address map so ELF
  segment addresses and manual bases are reflected. Branch targets are buttons;
  following one pushes history (Back button or Alt+Left). Direct call targets
  landing on listed instructions get guessed labels such as
  `sub_00400090 (guess)` with a title saying they are not confirmed. The UI
  resets when the file, contents or address map changes. The `disasm.worker`
  budget rule (15 KB) was already present and stays satisfied.
- **Binary diff logic (`src/hex/diff.ts`):**
  - **Same offsets** compares byte for byte, coalescing contiguous differing
    bytes into a changed change and reporting a tail length difference as one
    added/removed change.
  - **Aligned** uses content-defined chunks from a 32-byte rolling polynomial
    hash (base 257, boundary mask 0xff, min 32 / max 1024 bytes), hashes each
    chunk with FNV-1a plus length, keeps hashes unique in both files whose bytes
    match, and takes a longest increasing subsequence of B offsets as anchors.
    Gaps between anchors are trimmed for equal prefix/suffix, then diffed with
    Myers O(ND). Limits per gap: 64 KB combined gap bytes, 1024 edit distance and
    80 ms. A gap exceeding a limit becomes one `replaced` change (counted in
    `stats.replaced`, `limitHit` true) rather than thousands of edits. Stats
    count changed bytes as the paired minimum per change plus added/removed
    remainders.
  - **Diff view (`buildDiffView`, `diffRowAt`, `diffRowForOffsetA`)** is a pure
    segment/row model with 8 bytes per row, used by the virtualised panes and
    unit-tested; `findingsForChange`, `diffToJson` (`xzvac-hex-diff` v1) and
    `diffToText` are pure as well.
  - Unit tests (`tests/unit/hex-diff.test.ts`, 15 tests) cover same-offset
    grouping/tails, exact one-change insert/delete/modify, repetitive data,
    empty files, over-size and high-edit-distance `replaced` gaps, 120 random
    mutation scenarios with unchanged-gap equality checks, chunk coverage,
    row-model lookups, finding overlap and both exports.
- **Diff worker and UI (`src/workers/diff.worker.ts`, `src/ui/hex/diff.ts`):**
  a new lazy worker (`diff.worker`, 3.5 KB; a new 15 KB budget guard was added
  to `scripts/size-budget.mjs`, no existing budget raised) compares two Blobs
  after reading them into `Uint8Array`; each file is capped at 128 MB with a
  clear error. The Diff tab is a lazy Tools page (`cmd-diff` 6.6 KB) and bar
  button. It picks file B from other XZvac files or From PC, offers Aligned
  (default) and Same offsets modes (changing mode re-runs when a result is
  shown), reports changes and bytes changed/added/removed, lists changes with
  Prev/Next and finding names each change falls inside, draws a clickable
  change minimap, and shows side-by-side virtualised hex rows with synced
  scrolling and highlighted changed rows. JSON and text exports download from
  the result. `PagedSource` moved to `src/hex/paged-source.ts` (only the diff
  panes/tests use it, not the hex tab); the carve helpers are now loaded on
  demand in `hex-tab.ts` (`cmd-carve` 0.4 KB) so `cmd-hex-tab` has margin
  under 15 KB (14.2 KB).
- **Offline fix found by the new test:** preview responses carry `Vary: Origin`
  while service-worker install fetches have no Origin header; module-script
  requests (dynamic imports) send one, so `cache.match(req)` missed and offline
  dynamic imports failed. `public/sw.js` now uses `ignoreVary: true` on its
  cache lookups. `tests/e2e/offline.spec.ts` was extended to open a precached
  binary and run Disassembly while offline.
- **Budget work and sizes:** `cmd-hex-tab` 14.2 KB / 15 KB, `cmd-disasm`
  5.2 KB / 15 KB, `cmd-diff` 6.6 KB / 15 KB, `cmd-carve` 0.4 KB, `cmd-hex-guide`
  5.3 KB / 15 KB, `cmd-drawer` 7.1 KB, `cmd-inspector` 6.8 KB, `cmd-minimap`
  2.6 KB, `cmd-copyas` 1.0 KB, `xz-hex-tools` 14.8 KB (lazy, unbudgeted),
  `hex.worker` 14.2 KB / 15 KB, `disasm.worker` 3.5 KB / 15 KB (existing guard),
  `diff.worker` 3.5 KB / 15 KB (new guard), `core.worker` 38.0 KB / 40 KB,
  `verify.worker` 18.3 KB / 20 KB, `index` 126.7 KB / 130 KB, `cmd-guide`
  14.6 KB, `cmd-ide-core` 15.0 KB, `index.html` 5.3 KB / 8 KB; `xz-capstone`
  83.3 KB gz + `capstone.wasm` 3222.2 KB raw / 976.3 KB gz (vendored third-party
  assets, precached; 119 files total in the precache list). No budget was
  raised and the version stays 1.0.16.
- **Tests/measurements in this batch:** unit suite **315 tests / 30 files**
  (`tests/unit/hex-disasm.test.ts` 22 tests, `tests/unit/hex-diff.test.ts` 15
  tests). `tests/e2e/hex.spec.ts`: **14 passed in 2.0 min** (two new M7/M8
  tests); `tests/e2e/offline.spec.ts`: **1 passed in 17.0 s** (extended offline
  disassembly check). The repository now lists 71 Playwright tests in 19 specs;
  the full non-hex E2E suite was not rerun in this batch. No native `mksquashfs`
  or similar tools were needed for M7/M8; Capstone comparison used installed
  Python capstone 5.0.7 in a temp target (not a repo dependency).
- **Not done in this milestone batch:** milestone 9 Tier 2 signature formats,
  terminal `hexdump`/`strings`/`scan`/`entropy`/`carve` commands, and final
  polish; no disassembly editing (read-only listing). Diff materialises both
  files in the worker up to 128 MB per side rather than streaming; aligned diff
  is byte-level with no intraline/word view. Full non-hex E2E suite not rerun.

## Hex Analyser milestone 9: Tier 2 formats, terminal commands and polish

- **Tier 2 signature parsers (`src/hex/signatures/tier2/`):** added to the
  existing streaming scanner through `ALL_SIGNATURES = TIER1_SIGNATURES +
  TIER2_SIGNATURES`. New signatures: JFFS2 nodes (magic `19 85`, known node
  types only, `hdr_crc` = CRC-32 over the first 8 header bytes per the Linux
  JFFS2 layout), CramFS little- and big-endian (magic + `Compressed ROMFS`
  signature + declared size), UBI erase-counter (`UBI#`) and volume-ID
  (`UBI!`) headers (version/offset/volume fields + CRC-32 over bytes 0..59),
  UBIFS nodes (`31 18 10 06`; node type/length checks, superblock geometry and
  CRC-32 over bytes 8..len), Zstandard frames (descriptor reserved bits, window
  descriptor, dictionary ID/content-size fields), LZ4 frames (version, FLG/BD
  reserved bits, block size, optional content-size/dict-ID), bzip2 (`BZh1`..`9`
  plus block magic), LZMA alone (weak 0x5D magic: properties byte, power-of-two
  dictionary in 4 KB..1 GB and size field checked; always low confidence),
  TRX firmware (`HDR0`, length/fields and CRC-32 over bytes 12..length),
  Android boot images (v0-v2 page alignment and v3-v4 header size; declared
  total length checked against the file), ESP32 and ESP8266 images (magic 0xE9
  alone is rejected; segment count, SPI mode and entry address must look
  plausible, then `verifyData` walks either the 24-byte ESP32 or 8-byte ESP8266
  layout, streams segment data for the 0xEF-seeded XOR checksum, handles the
  optional 32-byte hash append and reports the layout), PNG (signature + IHDR
  length/type/width/height/colour fields), JPEG (JFIF/Exif or other valid
  marker), PDF (version + `%%EOF` in the last 2 KB), SQLite (magic, page size
  power of two, header versions, encoding, page count fits), DER certificates
  (outer SEQUENCE length fits and an X.509 RSA/ECDSA/Ed25519 OID is present in
  the first 1 KB) and tar entries (`ustar` at offset 257, 512-byte header
  checksum, octal fields, entry length). SquashFS older/big-endian already
  reports "version not parsed" by name.
- **Parser safety and confidence:** every parser bounds-checks reads, limits
  loops and never recurses. Low-confidence results stay hidden by default in
  the Findings drawer and terminal `scan` (use `scan --all` to see them).
  `verifyData` no longer upgrades findings whose header validation was already
  low (for example a PDF with an invalid version string). JFFS2 rejects
  unknown node types to avoid two-byte-magic noise; ESP rejects short or
  implausible headers rather than emitting magic-only findings. JFFS2 fixture
  CRC follows the documented 8-byte header CRC; UBI/UBIFS/TRX/ESP checksum
  conventions follow their documented layouts. No real `mksquashfs`,
  `mkimage` or vendor firmware was used; all Tier 2 fixtures are synthetic and
  generated by `scripts/gen-hex-fixtures.mjs`.
- **Fixtures and tests:** `scripts/gen-hex-fixtures.mjs` writes deterministic
  synthetic files under `tests/fixtures/hex/` (no vendor firmware).
  `tests/unit/hex-tier2.test.ts` (64 tests) checks every signature's valid
  fixture, specific metadata, non-zero-offset scanning, truncated headers
  (low confidence), a corrupted sample per parser (no high false positives),
  checksum mismatch reasons, random noise containing each magic (no high false
  positives), and 10,000 random/mutated inputs per Tier 2 parser (190,000
  `validate` calls, no throws). The existing Tier 1 parser fuzz test keeps its
  explicit timeout. Unit suite: **382 tests / 32 files**.
- **Streaming scanner performance (`src/hex/signatures/scan.ts`):** validators
  now receive a view into the current chunk buffer when the header fits (or
  reaches EOF), falling back to a source read only when it crosses a chunk
  boundary mid-file. This avoids per-candidate async reads (especially for
  weak one-byte magics) without changing chunk-overlap behavior. The scanner
  uses `ALL_SIGNATURES` by default; existing tests still pass.
- **Chunking / budgets:** the signature parsers and scanner were moved into
  shared `xz-signatures` chunks (13.2 KB gzip each; main and worker builds emit
  one each) via a new `vite.config.ts` split group; `hex.worker` dropped to
  8.3 KB, leaving headroom under its existing 15 KB guard. A new 15 KB guard
  was added for `xz-signatures` (no existing budget raised). `cmd-hex-tab`
  stays 14.2 KB / 15 KB; `cmd-disasm` 5.2, `cmd-diff` 6.6, `cmd-carve` helper
  0.4 + command 1.0, `cmd-hex-guide` 5.9, `cmd-hexdump` 0.7, `cmd-strings` 2.3
  (plus 0.6 entry), `cmd-scan` 0.7, `cmd-entropy` 0.4, `cmd-drawer` 7.1,
  `cmd-inspector` 6.8, `cmd-minimap` 2.6, `cmd-copyas` 1.0, `core.worker`
  38.3 / 40 KB, `verify.worker` 18.3 / 20 KB, `index` 126.7 / 130 KB,
  `cmd-guide` 14.6 KB, `cmd-ide-core` 15.0 KB, `index.html` 5.3 / 8 KB,
  `xz-hex-tools` 14.8 KB (lazy, unbudgeted), `disasm.worker`/`diff.worker`
  3.5 KB each. Version stays 1.0.16.
- **Terminal commands (`src/commands/advanced/` + `src/hex/terminal.ts`):**
  `hexdump <file> [offset] [length]` (16-byte rows with ASCII gutter; default
  256 bytes; accepts offset expressions and length magnitudes; caps output at
  64 KB with a note), `strings <file> [-n 4]` (shared `scanStrings`, minimum
  1..4096, control characters sanitised, result-cap note), `scan [--all] <file>`
  (shared `scanSignatures`/Tier 1 + Tier 2; hides low confidence unless `--all`;
  prints up to 2,000 lines plus a note; reports the 10,000 finding limit),
  `entropy <file>` (shared `computeEntropyMap` with 32 bins and an ASCII graph
  with bits/byte and honest label; empty file handled) and
  `carve <file> <offset> <length> <out>` (shares `carveRange`; uses CSS-free
  `Blob.slice` so the region is not loaded into memory; validates offset and
  length against the file, refuses regions past EOF and refuses to overwrite
  the source; `-y` allows replacing a different existing file via
  `replaceContent`; new files use `writeNewFile` and therefore the VFS quota
  checks; refuses locked system paths and folder targets). All five names
  were checked against the registry/aliases (no collisions) and added as lazy
  advanced Files commands. `docs/COMMANDS.md`, README and the in-app Hex guide
  were updated.
- **Tests in this batch:** unit suite **382 tests / 32 files**. Playwright:
  `tests/e2e/hex.spec.ts` **15 passed** and `tests/e2e/offline.spec.ts`
  **1 passed** in a combined **16 passed / 2.5 min** run (new command test
  covers all five commands, `scan --all`, hashes of carved files, refusals and
  errors). Existing `hex` flows, offline boot + offline disassembly, build and
  full size budget pass.
- **Measured performance (same machine, Windows, Chrome 159.0.6778.x headless,
  16 logical cores unless noted):** 500 MB first rows **129.1 ms** (target
  <300 ms), jump to 256 MB **34.0 ms** (target <100 ms), 100 MB hex search
  **291.9 ms** (target <2 s), 100 MB entropy map **487.3 ms** (target <3 s);
  long tasks: none for the 500 MB open and 100 MB search. A synthetic 100 MB
  random-source signature scan over Tier 1 + Tier 2 in the Node test runtime
  took **2,156 ms** (target <5 s; one existing gzip magic high-confidence
  match occurred by chance, Tier 2 produced no high false positives). The
  scanner's low-confidence hits were mostly existing PE `MZ` and other weak
  magic matches, hidden by default. **Not measured:** scroll-frame timing,
  memory with a 1 GB file open, and start-up/idle memory change; the 2 GB
  case was not tested.
- **Not verified / not done:** Tier 2 parsers were not compared against real
  images or vendor tools (synthetic fixtures only; some layout conventions such
  as UBI/UBIFS CRC ranges, Android v3+ lengths and ESP checksum seed follow
  documented headers rather than a tool comparison). The full non-hex E2E
  suite was not rerun in this batch after the final changes. Section 24 later
  ideas remain unbuilt.

## v1.0.16 add-all pass: Hex extras, diff/disasm upgrades, robustness and platform features

All items from the preceding roadmap were implemented without raising any existing
size budget and without bumping the version from **1.0.16**.

### Batch A - robustness and CI
- **Gzip false positives:** gzip high confidence now requires valid optional
  header fields (FEXTRA/FNAME/FCOMMENT/FHCRC bounds and terminators) and a valid
  first deflate block type read from `headerBytes` (4096 bytes); truncated,
  malformed or unsupported headers downgrade to low. Unit tests cover invalid
  headers, truncation, invalid block types and random noise.
- **Terminal scan/strings/entropy:** `scan [--all] [--json] <file>` supports
  `--json` output `{file,size,scanned,truncated,hiddenLow,findings}` and low
  confidence is hidden unless `--all`; `scan`, `strings` and `entropy` report
  throttled progress for files ≥1 MB, clear progress on finish, and throw
  `AbortError` on cancel.
- **CI:** new `.github/workflows/e2e.yml` runs the full Playwright suite on
  `workflow_dispatch` and nightly at 03:00 UTC, uploading `test-results` and
  `playwright-report` on failure. Deploy still runs unit tests, build and size.

### Batch B - Hex Analyser extras (lazy `xz-hex-analyze` chunk, 6.1 KB)
- New `src/hex/analysis.ts`: byte histogram, 65536-entry digraph counts,
  mapped 4-byte LE/BE pointer finder (stride 1/4, max 2,000 hits, 1 MB chunking,
  cancel/progress) using `offsetOf(map, value)`, and CRC-32/Adler-32/FNV-1a/
  CRC-16/sum checksums with LE/BE target-byte matching.
- New **Analyze** tab in the lazy Tools panel: histogram and 256×256 colored
  digraph plot for selection (or 4 KB from cursor, capped at 1 MB), pointer
  list with click-to-jump, checksum finder (range limit 8 MB), split view of
  two offsets (1..4096 bytes), gzip-region decompression via
  `DecompressionStream` into a new VFS file (compressed selection ≤64 MB,
  output limit default 16 MB, configurable 1..64 MB), and a read-only SquashFS
  4 listing (metadata blocks raw or gzip/xz/zstd via DecompressionStream plus
  raw LZ4 block; root/inode/directory parsing, 5,000-entry default cap, no
  mount/unpack). SquashFS synthetic fixtures added by
  `scripts/gen-hex-fixtures.mjs` (raw and gzip metadata).
- **Editable custom signatures:** strict JSON file
  `/home/user/hex-signatures.json` (`format: "xzvac-hex-signatures"`,
  `version: 1`, max 100 signatures; magic 1..64 bytes, optional magicOffset,
  headerBytes ≤4096, confidence low/medium/high, min/max file size). Saving
  validates and normalizes hex; the worker appends parsed signatures to
  `scanSignatures` (`extraSignatures`), and the terminal `scan` reads the file
  (invalid files are ignored with a note unless `--json`). Limits keep magic
  matching bounded.
- **Disassembly symbols and export:** new `src/hex/symbols.ts` reads ELF
  `.symtab`/`.dynsym` (32/64-bit, local/global/weak function/object symbols)
  and PE COFF symbols (including long names through the string table, skipping
  aux entries). Disasm labels confirmed symbols first and falls back to guessed
  call-target labels; Export text downloads a labeled `.asm.txt` listing and
  Export JSON downloads `xzvac-hex-disasm` v1.
- **Diff upgrades:** `diffToHtml` builds a standalone, script-free escaped HTML
  report with capped byte previews for up to 200 changes, exported from the
  Diff tab. New `src/hex/disasm/instdiff.ts` implements Myers-based
  instruction-level diffing; **Compare instructions** disassembles the first
  16 KB of both files with the existing disasm worker and shows same/changed/
  added/removed rows (3,000 instructions per side, first 2,000 rows shown).
- **Verification of Batch B/C/D:** new unit tests for analysis/gzip/SquashFS/
  custom signatures (`hex-analyze`), symbols/export/instruction diff/HTML
  report (`hex-disasm-extras`), plus E2E `hex-extras.spec.ts` for Analyze tab,
  checksum, split view, SquashFS listing, custom signature scan and `scan --json`.

### Batch C/D - platform features
- **Partial checkpoints:** `StoredSnapshot.scope` records absolute
  `/home/user` paths when a checkpoint is limited to one file/folder (the
  Summariser Scope selector lists all files plus folders and files). Partial
  checkpoints compare only within their scope (both before and live maps are
  filtered), and history entries show `partial: path`.
- **Restore one file/folder:** `Vfs.restoreSnapshot(snap, target?)` validates
  paths, refuses before changing anything if a referenced blob is missing,
  restores only the target (or partial scope/all home), removes extra live
  files in the restored scope, deletes conflicting nodes, reuses unchanged
  blob ids and references snapshot blobs directly without copying. Summariser
  rows have Restore plus a target box (blank = whole checkpoint/scope).
- **Single-hunk revert with undo:** new `src/engine/revert.ts` computes the old
  side of one hunk (handles context, pure inserts/deletes with newCount 0,
  empty files and trailing newline). Core `revertPromptHunk` re-runs the diff
  against the chosen base, verifies the live text still matches, writes the
  reverted text preserving EOL/BOM, and keeps up to 20 undo tokens in memory;
  `undoPromptRevert` restores the previous text. For the unsaved IDE buffer target,
  the drawer computes the reverted text with the same helper and calls
  `NotepadController.applyBufferText`, updating the IDE editor and marking it
  dirty; Undo revert restores the old buffer text. Prompt diff hunk headers have
  **Revert hunk** and the pane has **Undo revert**.
- **Verify deep mode:** `verify --deep` passes `deep: true` to the verify
  worker (default is the previous recorded-hash check). Deep mode hashes every
  referenced live and checkpoint blob once (SHA-256), checks recorded content
  hashes from the digest map, validates snapshot entry shape and declared vs
  actual blob sizes, and reports `All blob hashes` / checkpoint consistency
  issues. Repair guidance remains limited to pointing at `fsck --repair`.
- **BIOS alias/disabled import-export and command filter:** Alias tab adds
  **Import** / **Export** actions producing/reading
  `xzvac-bios-lists.json` (`xzvac-bios-lists` v1 with `aliases` and `disabled`),
  validating names/commands before saving. Cmds tab `/` opens a filter prompt
  matching command name, alias, group or summary. Verify worker stayed under
  its 20 KB guard (19.9 KB).
- **Notepad multi-document tabs:** the classic overlay keeps multiple `Doc`
  records (name, path, text, dirty, cursor, EOL/BOM, read-only, resolver).
  Tab strip supports switching, closing, `+`/Ctrl+T for untitled documents and
  **Open** for existing VFS files; saves route through new host callbacks in
  `main.ts` (`tabWriteText` for new/existing extra docs; original command docs
  still resolve their `EditResult` promise). Drafts remain per document, and
  all docs close/hide cleanly.
- **Media playlist import/export:** new `src/media/playlist.ts` parses/exports
  `xzvac-media-sets` v1 JSON and M3U/M3U8 (path/basename matching against the
  library, kind classification, limits), and builds queue M3U. Media tab adds
  Import (JSON/M3U), Export all sets JSON, and Export M3U for the queue, with
  unique-name merging and tests.
- **Offline asset freshness badge:** verify worker adds lightweight
  `freshness()` reusing its sw.js precache/cache reader (no network fetch of
  missing assets); page shows `Offline: fresh/stale/missing/unknown` in the
  tab bar, refreshed after boot and on `online`.
- **Not done from the old ideas list:** broader media-aware Summariser notes,
  side-by-side/word-diff/overview views, `.patch` export, multi-part prompts,
  `summary --json/--markdown`, checkpoint content search/history tools, BIOS
  alias descriptions and "keep app-shell cache" wipe option remain unbuilt.
  Tier 2 real-tool validation was not possible here because `mksquashfs`,
  `mkimage`, `gzip`, `xz`, `readelf`, `objdump` and `7z` are not installed on
  this machine; Python Capstone validation from M7 still applies.

### Second add-all - reverse-engineering toolkit

- **Structured binary inspector (`Info` tab):** new pure `ByteSource` parsers in
  `src/hex/formats/` (`core`, `elf`, `pe`, `macho`, `packs`, `fdt`, `partitions`,
  `intelhex`, `dotnet`, `index`) produce one `BinaryReport` model (summary fields,
  sections, tables, tree entries, notes, hints) rendered by the lazy
  `src/ui/hex/info.ts` page with clickable offsets and JSON export.
  - ELF 32/64 headers, program headers, section headers/names, symbols,
    relocations, dynamic/import/export tables and debug/comment notes.
  - PE/PE+ headers, sections, data directories, imports/exports, resources, TLS,
    relocations, certificate table, Rich header, overlay, COFF symbols. When the
    CLR directory is present, `dotnet.ts` additionally decodes the CLI header,
    BSJB metadata root/version, streams and #~ tables (Module, TypeDef, MethodDef,
    Assembly, AssemblyRef, ManifestResource, nested/generic tables accounted for
    in row sizing), heaps and managed entry point; unsupported/truncated tables
    stop cleanly with a note.
  - Mach-O/fat headers, WebAssembly sections/types/imports/exports/names, Java
    class constant pool/members/code attributes, DEX header tables, FDT nodes and
    properties, MBR/GPT partition entries, and Intel HEX / Motorola S-record
    segments plus bounded image assembly.
  - Heuristics add packer/toolchain markers (UPX, ASPack, VMProtect, .NET/BSJB,
    Go/Rust, MSVC, GCC/Clang, PyInstaller, AutoIt, Electron), packer-like section
    names and entropy warnings for executable sections.
- **Container browser (`Containers` tab):** `src/hex/containers.ts` detects and
  lists ZIP (existing ZIP reader adapter), TAR, TAR.GZ, gzip/xz/bzip2/zstd/LZ4
  streams, SquashFS 4, CramFS (both byte orders), UBI/UBIFS/JFFS2 recovery-style
  structure scans, uImage, Android boot images, FDT, MBR/GPT and HEX/S-record
  images. `extractContainerEntry` is bounded (default 16 MB, 1-128 MB selector)
  and writes a new XZvac file with a sanitized name; SquashFS extraction in
  `squashfs.ts` handles full uncompressed data blocks and fragments, with clear
  errors for unsupported/corrupt data. Nothing is mounted or executed.
- **Disassembly workbench:** new `src/hex/disasm/analysis.ts` discovers functions
  (entry/symbols/call-target seeds/manual functions), basic-block CFGs with
  successors, a call graph and call/jump/data/string cross-references, plus
  pointer-based string references. The Disasm side panel shows functions, CFG
  blocks and xrefs; labels, comments, manual functions and imported symbols
  (`{address:name}` or exported annotations JSON) are validated and persisted in
  `localStorage` per file name+size. Exports include JSON and IDA/Ghidra Python
  scripts. Analyze decodes a 16 KB selection/cursor window with capped lists.
- **Instruction diff range:** Binary Diff now accepts explicit A/B offsets and a
  byte length (1-256 KB; decimal, `0x` hex or K/M suffix), detects architecture
  from the file headers, and falls back to 0 / PE `.text` when offsets are blank;
  invalid input reports a clear error instead of guessing.
- **Analyze upgrades:** the pointer finder supports width 4 or 8 bytes with the
  existing aligned/any stride choice, and **Find string refs** maps strings in
  the first 8 MB to the 4/8-byte pointers that reference their mapped addresses.
- **Templates v2:** `src/hex/templates.ts` stays strict JSON with no expressions
  or code. v2 adds `count`, nested `struct` (`fields`), `bitfield` (`bits`),
  `pointer` (length 4/8, optional `base` resolved to a file offset), string
  `encoding`, `enum` labels and `when` (`equals`/`min`/`max` against previously
  declared fields, validated at parse time); depth, field-count, expanded-field,
  JSON and byte-size limits remain enforced. v1 templates are unchanged.
- **Custom signatures v2:** `src/hex/signatures/custom.ts` accepts v1 and v2
  files (v1 remains strict and rejects v2 keys/wildcards). v2 adds `??` and
  nibble wildcards, byte `mask` ANDed into the magic, `alignment` 1-4096,
  `additional` patterns, `values` (1/2/4/8 byte LE/BE), `strings`
  (ASCII/UTF-8/UTF-16LE/BE) and `checksum` validation (crc32, adler32, fnv1a32,
  sum8, sum16le, sum16be) over bounded header/body reads; `mask` must leave the
  first byte fixed for streaming search. Canonical output is v2. The custom
  compiler moved to its own shared chunk (`xz-hex-custom-sig`) so the existing
  `xz-signatures` 15 KB guard stays green.
- **Case workspace and reports:** `src/hex/casefile.ts` and lazy
  `src/ui/hex/case.ts` implement `xzvac-hex-case` v1 JSON (`*.hexcase.json`)
  with name/notes/history and up to 200 file entries (size, SHA-256, notes,
  findings, bookmarks, templates, annotations, evidence). Recipes are strict
  JSON allowlists (`hash`, `info`, `scan`, `strings`, `containers`, `report`)
  with no expressions/code and run only on the open file; cases save to
  `/home/user`, load/import, and export Markdown plus a standalone script-free
  HTML report with escaped content.
- **Build/chunking:** Vite split groups add `xz-hex-info`, `xz-hex-containers`,
  `xz-hex-case`, `xz-hex-formats`, `xz-hex-containers-core` and
  `xz-hex-custom-sig`; `scripts/size-budget.mjs` adds explicit guards for these
  new lazy chunks and none of the existing limits were raised.
- **Verification:** new unit tests `hex-v2.test.ts` (signature v2, template v2,
  case/report/recipe, disasm analysis/string refs) and `hex-formats.test.ts`
  (ELF, PE/.NET metadata, FDT, MBR, Intel HEX, WASM, Java, DEX, containers,
  synthetic SquashFS extraction, TAR/TAR.GZ extraction, ZIP, uImage, GPT,
  Mach-O and S-record parsing) bring the unit suite to **425 tests / 38 files**
  (all passing). E2E: all **84 Playwright tests across 22 specs** passed on
  this build line in grouped runs (including the new `addall2.spec.ts` 3/3,
  `hex.spec.ts` 15/15, `hex-extras`, `addall`, `backup`, `bench`, `bios`,
  `boot`, `editor`, `files`, `github-ide`, `ide-*`, `media`, `notepad-ide`,
  `offline`, `prompt`, `recovery`, `system`, `tabs` and `verify`).
  TypeScript `--noEmit`, `npm run build` and `npm run size` pass: `index`
  128.7/130 KB, `core.worker` 39.2/40, `verify.worker` 19.9/20,
  `cmd-hex-tab` 14.3/15, `cmd-guide` 14.9/15, `xz-signatures` 13.5-13.6/15
  (three build graphs), `xz-hex-formats` 20.7/25, `xz-hex-info` 2.1/15,
  `xz-hex-containers` 2.5/15, `xz-hex-case` 4.5/20, `xz-hex-custom-sig`
  4.4/10, `xz-hex-containers-core` 7.4/20, `index.html` 5.8/8.

## v1.1.0: dedicated Toolkit tab

- **Version:** bumped from **1.0.16** to **1.1.0** in `package.json`, Vite's version
  fallback, BIOS/core worker fallbacks and `bundledVersion()`. `SAVED_BUILDS` now
  contains v1.0.2, v1.0.6, v1.0.8, v1.0.15, v1.0.16 and **v1.1.0**; switching to an
  older saved build still reports only that identity while the bundled code is 1.1.0.
- **Top-level Toolkit tab:** new lazy workspace tab `Toolkit` (`src/ui/toolkit/`)
  added to `ToolTabKind`, `TOOL_META`, `#tab-menu` and `#tab-toolkit`. Open with
  `launch newtab toolkit` (aliases `tools`, `re toolkit`, `reverse engineering`,
  `reverse engineering toolkit`) or the `+` menu. The tab has its own file bar:
  **Open** (XZvac picker), **From PC** (in-place, gated by `fileupload true`), file
  name/size, **Open in Hex** at the current offset, and an offset bar (decimal,
  `0x` hex, `K`/`M`, `end-16`) showing the mapped ELF/PE address when available.
  Workspace passes an `openHex(path, offset)` callback so Toolkit pages can jump
  to or open extracted files in the Hex Analyser tab.
- **Toolkit pages:** the tab hosts seven internal pages and lazily imports each
  one on first visit: **Info**, **Containers**, **Templates**, **Analyze**,
  **Disasm**, **Diff** and **Case**. The existing shared page modules are reused
  with a Toolkit-specific read-only host:
  - Info/Containers get a file view, `jumpTo` (sets offset and opens Hex for VFS
    files), bounded `saveBinaryAs`, and `openPath`.
  - Analyze gets the Toolkit offset as cursor (no grid selection; 4 KB from the
    cursor), a detected address map, custom signature file read/write in
    `/home/user/hex-signatures.json`, and saves extracted gzip output as new VFS
    files.
  - Disasm gets the Toolkit offset as cursor and the detected address map; its
    analysis panel, annotations, label/localStorage persistence and IDA/Ghidra
    exports work unchanged.
  - Diff gets the current file as side A, XZvac/PC file selection as B, the
    address map and emits status messages through the Toolkit status bar.
  - Case gets the current file, templates from the Toolkit Templates page,
    `/home/user` case/signature file helpers, and can save/load cases.
  - Templates has a standalone page (`src/ui/toolkit/templates.ts`, `tk-tpl-*`
    ids) sharing the same strict v1/v2 template parser/applier and output table.
- **Build/chunking:** Vite splits `src/ui/toolkit/` into `xz-toolkit` (6.4 KB gzip
  in this build) with a new 15 KB guard in `scripts/size-budget.mjs`; `xz-hex-*`
  page chunks are reused and remain within their existing/added guards. The
  `index.html` boot shell grew to 5.9 KB / 8 KB.
- **Tests/docs:** `tests/e2e/toolkit.spec.ts` covers launch, picker, Info,
  Templates, Containers extraction, offset display, Analyze, Disasm, Diff, Case
  and Open in Hex; `tabs.spec.ts` now expects five + menu entries; version
  assertions in unit and E2E were updated to v1.1.0 with six saved builds.
  README, COMMANDS and the in-app guides describe the Toolkit tab.
- **Verification:** unit suite **425 tests / 38 files** and TypeScript pass.
  Post-change E2E run covered the affected specs: **26 passed** across
  `toolkit`, `tabs`, `recovery`, `boot`, `bios`, `github-ide`, `offline` and
  `system` (including the new Toolkit flow and v1.1.0 saved-build switching).
  Build and size guard pass: `index` 128.7/130 KB, `core.worker` 39.3/40,
  `verify.worker` 19.8/20, `xz-toolkit` 6.4/15, `xz-hex-*` chunks unchanged
  under their guards, `index.html` 5.9/8.

### Previous add-all verification snapshot
- Snapshot before the second add-all toolkit (current counts are in the section above): unit suite
  **408 tests / 36 files** passing (includes 10,000-input Tier 2
  fuzz, gzip fuzz, instruction/symbol/playlist/revert tests). TypeScript
  `--noEmit`, `npm run build`, `npm run size` pass with no existing budget
  raised: `index` 128.7/130 KB, `core.worker` 39.2/40, `verify.worker`
  19.9/20, `cmd-hex-tab` 14.3/15, `xz-signatures` 14.7/15 (both), `cmd-guide`
  14.9/15, `index.html` 5.8/8; lazy `xz-hex-tools` 15.4 and `xz-hex-analyze`
  6.1 are unbudgeted.
- E2E: full Playwright suite **80 passed / 11.9 min** on the build before the
  last buffer-revert test was added (includes the first 7 `addall.spec.ts`
  tests, `hex-extras.spec.ts`, and all previous specs: backup, bench, bios,
  boot, editor, files, github-ide/ide-qol/ide-review/ide-v15, hex, media,
  notepad-ide, offline, prompt, recovery, system, tabs, verify). The added
  8th `addall.spec.ts` test (buffer hunk revert + undo) was built and passed
  separately (1 passed / 13.8 s); the combined suite after that test addition
  is 81 tests and was not rerun end-to-end in one command.
- Measured on this machine (AMD Ryzen 7 8745HS, 32 GB, Windows, headless
  Chrome 159, single run): 1 GB synthetic File first rows **275.6 ms** (target
  <300), 512 MB jump **19.9 ms** (<100), 150 scroll frames **0 long tasks**,
  rAF callback p50 **4.9 ms** / p95 **10.8 ms** / max **16.4 ms** (headless
  compositor interval ~21 ms); whole-origin memory **11.0 MiB idle**, **20.8
  MiB with 1 GB open** (+9.8 MiB, target <150 MB). A 2 GB synthetic File was
  accepted and shown as 2.0 GB but Chrome could not read slices from that
  synthetic File (placeholders + minimap read error), so the 2 GB read/jump
  path remains unverified. Pre-change idle memory baseline was not captured.
- Tier 2 fixtures remain synthetic; no vendor firmware was used.

## Environment notes

- Chrome used for tests and samples: 159.0.6778.x (headless on Windows). The isolated context
  reports 10 GB of offered quota in fresh Playwright profiles, which is why sample outputs show
  10.0 GB rather than a larger disk.
- A dedicated e2e hook `window.__xzvac` (`ready`, `busy`, `text`, `screen`, `alt`, `activeTab`,
  `tabs`) is exposed by `src/main.ts` for the automated tests because the WebGL renderer keeps no
  text in the DOM. It is read-only and not used by any feature.
- `npm test` is limited to `tests/unit` via `vitest.config.ts`; otherwise Vitest would try to run
  the Playwright specs.

## Ideas for later (not implemented)

The first add-all pass completed partial checkpoints + restore + hunk revert (saved file and IDE
buffer), `verify --deep`, BIOS alias/disabled import-export and command filter, Notepad
multi-document tabs, media playlist import/export, the offline freshness badge, and the
standalone script-free HTML Hex diff report. Still on the table:

- **Summariser - richer context:** media-aware notes via `probe` (e.g. "image resized
  1920x1080 -> 1280x720"), dependency-diff notes from package.json, follow imports to add the
  signatures a changed file depends on, per-line review notes written into the prompt, and a
  small template language for custom sections.
- **Summariser - more views and exports:** side-by-side view with synced scrolling, overview
  strip, word-diff mode for prose, `.patch` export, a standalone script-free HTML *review*
  report (the Hex diff HTML export exists), multi-part prompts ("part 1 of 3") when one prompt
  is too large, `summary --json`/`--markdown`.
- **Summariser - history tools:** compare a function across several checkpoints, search
  checkpoint contents, changelog grouped by commit type, a simple "when did this line appear?".
- **BIOS follow-ons:** alias descriptions and a "keep app-shell cache too" option on wipe for
  fully offline fresh starts.
- **Real-tool validation:** compare Tier 2 parsers with `mksquashfs`, `mkimage`, real gzip/xz
  and vendor Android/ESP images where the tools become available (not installed on this machine).

## v1.1.0: add-everything Toolkit and platform pass

- **Container extraction and recovery:** `src/hex/containers.ts` adds regular-file extraction
  for CramFS (directory walk with bounded zlib block decompression and stored blocks), marks
  bounded UBI/UBIFS/JFFS2 recovery entries extractable as exact raw slices, and detects PE
  images so sections/resources/certificates can be recovered. The Containers page adds
  **Extract all** (saves every extractable entry into a fresh `recovered-<name>` folder under
  `/home/user`, unique names, 1000 files / 128 MB limit) and **String refs** (extracts a raw
  entry, scans printable strings and pointer xrefs, jumps to the referencing offset).
- **Batch save API:** `CoreApi.tabSaveBinaryBatch` (`src/shell/tabs-core.ts`) creates a unique
  folder with `vfs.mkdirs`, sanitizes entry names, dedupes collisions and reports saved/skipped
  counts. No existing budget was raised.
- **Binary diff patches:** `src/hex/diff-patch.ts` builds `xzvac-hex-patch` v1 files from
  aligned/same-offset diff changes and applies them only after verifying every old byte;
  length-changing hunks are supported by writing ascending offsets. Diff UI adds **Export
  patch** and **Apply patch** (saves the patched copy as a new VFS file without touching A).
- **Disassembly depth:** `src/hex/disasm/recursive.ts` performs bounded recursive disassembly
  following direct call/branch targets; `analysis.ts` adds branch/call/return classifiers and
  a stack-style pseudocode/IR renderer. The Disasm UI adds a **Recursive** action, an SVG
  control-flow graph built from basic blocks and successors (clickable nodes), a pseudocode/IR
  panel, and grouped/filterable incoming/outgoing/function xrefs with jump-to-offset.
- **PE/.NET/WASM/DEX depth:** PE parsing adds a recursive resource tree (manifest/version
  preview, section data), certificate table summaries (DER OID/text/time) and merges .NET
  entries; `.NET` builds a type/method tree and decodes IL method bodies; WASM code sections
  decode function bodies; DEX class_data/code_item decodes Dalvik instructions. The three
  decoder modules (`il.ts`, `wasm-disasm.ts`, `dex-disasm.ts`) are excluded from
  `xz-hex-formats` and loaded via dynamic `import()` so existing chunk guards stay green.
  Info symbol/export/import rows with offsets can jump to Disasm in Toolkit hosts.
- **Firmware Map:** new Toolkit page `map` (`src/ui/toolkit/map.ts`) renders an entropy heat
  strip with region overlays from the Info report and a clickable region list; the Toolkit
  now has eight pages (`info, containers, templates, map, analyze, disasm, diff, case`).
- **Case workspace:** `xzvac-hex-case` v1 stays the on-disk format; new optional `iocs`
  (urls/ips/hashes/emails) and history fields are additive. **Analyze all files** scans every
  case file, dedupes findings by type/offset/length keeping highest confidence, extracts and
  merges IOCs. Named recipe libraries use `xzvac-hex-recipes` v1 at
  `/home/user/hex-recipes.json` with strict validation/import/export; recipes run on the open
  file, all case files or a folder with progress and Cancel, and export recipe JSON/HTML
  reports. Cases can be saved encrypted as `xzvac-hex-case-encrypted` v1 (PBKDF2-SHA256,
  60,000 iterations, AES-GCM 256, base64 salt/IV/ciphertext, WebCrypto only); wrong passwords
  fail cleanly and plain saves keep the exact `.hexcase.json` format.
- **Summariser and review exports:** the prompt drawer adds unified / side-by-side / word-diff
  display modes, `.patch` export over all changed text files, a standalone script-free HTML
  review report (all content escaped, no `<script>`), and multi-part prompt splitting
  (`src/engine/parts.ts`, numbered parts with Prev/Next). `summary` gains `--json`,
  `--markdown`/`--md` and `--out <file>` (saves the report under `/home/user`); unknown options
  are rejected. The CLI guide keeps its existing 15 KB budget.
- **Platform polish:** `settings export [file]` / `settings import [file]` use a strict
  `xzvac-workspace-settings` v1 bundle (allowlisted settings, aliases, disabled commands,
  keybindings, recipe library). Bundle logic lives in lazy `cmd-settings-bundle` so
  `core.worker` returns to 39.4 KB. The new command palette (`Ctrl+Shift+P`) searches tabs,
  Toolkit pages, commands and files; `Alt+1..6` switch tabs and `Alt+Shift+1..8` open Toolkit
  pages. A new parser fuzz suite mutates/truncates every container/format fixture and checks
  absurd-size rejection and bounded row counts.
- **Docs:** README, COMMANDS and the in-app Hex guide describe the new actions, formats and
  shortcuts (the core guide chunk was left under its existing 15 KB guard).
- **Verification:** unit suite **437 tests / 40 files** passes (new
  `hex-toolkit-v110.test.ts` and `hex-parser-fuzz.test.ts`, extended `hex-formats.test.ts`).
  TypeScript, build and size guard pass with no existing budget raised: `index` 128.7/130 KB,
  `core.worker` 39.4/40, `verify.worker` 19.8/20, `cmd-hex-tab` 14.3/15, `cmd-guide` 14.9/15,
  `xz-signatures` 13.5-13.6/15, `xz-hex-formats` 23.5/25, `xz-hex-containers-core` 8.2/20,
  `xz-hex-containers` 4.0/15, `xz-hex-case` 8.5/20, `xz-hex-info` 2.2/15, `xz-toolkit` 8.5/15,
  `xz-hex-custom-sig` 4.4/10, `index.html` 5.9/8; new lazy chunks `cmd-il` 2.3,
  `cmd-wasm-disasm` 1.4, `cmd-dex-disasm` 2.0 and `cmd-settings-bundle` 2.5 KB (all <= 15).
  E2E: **88 Playwright tests across 24 specs** passed in two grouped runs (including the new
  `v110.spec.ts` 3/3, updated `toolkit.spec.ts`, `addall2.spec.ts` and all existing specs).
