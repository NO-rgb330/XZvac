import type { CoreApi, TabMediaFile, TabOpenMedia } from '../shell/protocol';
import { formatBytes } from '../shell/format';
import { buildMediaSetsJson, buildQueueM3u, parseM3u, parseMediaSetsJson } from '../media/playlist';
import type { ToolController } from './tool';
import './media-player.css';

type MediaKind = 'audio' | 'video' | 'image';
type LoopMode = 'off' | 'all' | 'one';
type SetKind = 'playlist' | 'images' | 'videos';
type FilterKind = 'all' | MediaKind;

interface MediaSet {
  id: string;
  name: string;
  kind: SetKind;
  paths: string[];
  createdAt: number;
}

interface Prefs {
  volume: number;
  loop: LoopMode;
  shuffle: boolean;
  speed: number;
  slideMs: number;
  muted: boolean;
  fitted: boolean;
}

interface MakerState {
  editingId: string | undefined;
  kind: SetKind;
  selected: Set<string>;
}

const PREFS_KEY = 'xzvac:media:prefs';
const SETS_KEY = 'xzvac:media:sets';
const SPEEDS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const INTERVALS: readonly number[] = [1000, 2000, 3000, 5000, 10000];
const DEFAULT_PREFS: Prefs = { volume: 100, loop: 'off', shuffle: false, speed: 1, slideMs: 3000, muted: false, fitted: true };
const SET_LABEL: Record<SetKind, string> = { playlist: 'Playlist', images: 'Image set', videos: 'Video set' };
const SET_KINDS: readonly SetKind[] = ['playlist', 'images', 'videos'];
const DEFAULT_IDLE = 'Choose a file from the library, or press Play list.';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

function shuffleInPlace<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
}

function cleanName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 48);
}

function loadPrefs(): Prefs {
  const out: Prefs = { ...DEFAULT_PREFS };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return out;
    const v = JSON.parse(raw) as Partial<Prefs>;
    if (typeof v.volume === 'number' && Number.isFinite(v.volume)) out.volume = Math.max(0, Math.min(300, Math.round(v.volume / 5) * 5));
    if (v.loop === 'off' || v.loop === 'all' || v.loop === 'one') out.loop = v.loop;
    if (typeof v.shuffle === 'boolean') out.shuffle = v.shuffle;
    if (typeof v.speed === 'number' && SPEEDS.includes(v.speed)) out.speed = v.speed;
    if (typeof v.slideMs === 'number' && INTERVALS.includes(v.slideMs)) out.slideMs = v.slideMs;
    if (typeof v.muted === 'boolean') out.muted = v.muted;
    if (typeof v.fitted === 'boolean') out.fitted = v.fitted;
  } catch {
    /* unreadable preferences: use defaults */
  }
  return out;
}

function loadSets(): MediaSet[] {
  try {
    const raw = localStorage.getItem(SETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: MediaSet[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Partial<MediaSet>;
      if (typeof o.id !== 'string' || typeof o.name !== 'string') continue;
      if (o.kind !== 'playlist' && o.kind !== 'images' && o.kind !== 'videos') continue;
      if (!Array.isArray(o.paths)) continue;
      const paths = [...new Set(o.paths.filter((p): p is string => typeof p === 'string').slice(0, 500))];
      out.push({ id: o.id.slice(0, 64), name: cleanName(o.name) || 'Untitled', kind: o.kind, paths, createdAt: typeof o.createdAt === 'number' ? o.createdAt : Date.now() });
      if (out.length >= 200) break;
    }
    return out;
  } catch {
    return [];
  }
}

const HTML = `
<div class="mp-wrap" data-kind="none">
  <aside class="mp-side mp-lib" aria-label="Media library">
    <div class="mp-head"><span>Library</span><span id="mp-lib-count" class="mp-dim"></span></div>
    <div class="mp-filters" role="group" aria-label="Filter media">
      <button type="button" class="mp-btn mp-filter active" data-filter="all" aria-pressed="true">All</button>
      <button type="button" class="mp-btn mp-filter" data-filter="audio" aria-pressed="false">Audio</button>
      <button type="button" class="mp-btn mp-filter" data-filter="video" aria-pressed="false">Video</button>
      <button type="button" class="mp-btn mp-filter" data-filter="image" aria-pressed="false">Images</button>
    </div>
    <div class="mp-list-actions">
      <button type="button" class="mp-btn" id="mp-play-list" title="Replace the queue with the files shown and play">Play list</button>
      <button type="button" class="mp-btn" id="mp-add-list" title="Append the files shown to the queue">Add list</button>
      <button type="button" class="mp-btn" id="mp-shuffle-list" title="Shuffle the files shown into the queue and play">Shuffle</button>
    </div>
    <div id="mp-files" class="mp-list" role="listbox" aria-label="Media files"></div>
    <div id="mp-empty" class="mp-empty">No media here yet. Import audio, video or images with 'import'.</div>
    <div class="mp-refresh-row"><button type="button" class="mp-btn" id="mp-refresh">Refresh library</button></div>
  </aside>

  <section class="mp-main" aria-label="Player">
    <div class="mp-now"><span id="mp-title" class="mp-title">Nothing loaded</span><span class="spacer"></span><span id="mp-info" class="mp-info"></span></div>
    <div class="mp-stage" id="mp-stage">
      <video id="mp-video" playsinline hidden></video>
      <img id="mp-image" alt="" hidden draggable="false">
      <div id="mp-audio-card" class="mp-audio-card" hidden><div class="mp-audio-badge">AUDIO</div><div id="mp-audio-name" class="mp-audio-name"></div></div>
      <div id="mp-idle" class="mp-idle">${DEFAULT_IDLE}</div>
    </div>
    <div class="mp-seek-row">
      <button type="button" class="mp-btn" id="mp-prev" title="Previous (Left arrow)">Prev</button>
      <button type="button" class="mp-btn mp-primary" id="mp-play" title="Play / Pause (Space)">Play</button>
      <button type="button" class="mp-btn" id="mp-next" title="Next (Right arrow)">Next</button>
      <button type="button" class="mp-btn" id="mp-stop" title="Stop">Stop</button>
      <input id="mp-seek" class="mp-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="Seek">
      <span id="mp-time" class="mp-time">0:00 / 0:00</span>
    </div>
    <div class="mp-ctl-row">
      <button type="button" class="mp-btn" id="mp-loop" title="Cycle loop: off, all, one (L)">Loop: off</button>
      <button type="button" class="mp-btn" id="mp-shuffle" title="Shuffle automatic next (S)">Shuffle: off</button>
      <button type="button" class="mp-btn mp-media-only" id="mp-ab-a" title="Set A-B loop start">Set A</button>
      <button type="button" class="mp-btn mp-media-only" id="mp-ab-b" title="Set A-B loop end">Set B</button>
      <button type="button" class="mp-btn mp-media-only" id="mp-ab-clear" title="Clear A-B loop">A-B clear</button>
      <span id="mp-ab-label" class="mp-dim mp-media-only">A-B off</span>
      <span class="spacer"></span>
      <button type="button" class="mp-btn mp-media-only" id="mp-speed" title="Playback speed">1x</button>
    </div>
    <div class="mp-ctl-row">
      <button type="button" class="mp-btn mp-media-only" id="mp-mute" title="Mute (M)">Mute: off</button>
      <input id="mp-volume" class="mp-volume mp-media-only" type="range" min="0" max="300" step="5" value="100" aria-label="Volume, up to 300% boost">
      <span id="mp-volume-label" class="mp-vol-label mp-media-only">100%</span>
      <button type="button" class="mp-btn mp-img-only" id="mp-interval" title="Slideshow interval">Slide: 3s</button>
      <button type="button" class="mp-btn mp-img-only" id="mp-zoom-out" title="Zoom out">-</button>
      <button type="button" class="mp-btn mp-img-only" id="mp-zoom-in" title="Zoom in">+</button>
      <button type="button" class="mp-btn mp-img-only" id="mp-fit" title="Fit image or show actual size">Fit: on</button>
      <button type="button" class="mp-btn mp-img-only" id="mp-rot-l" title="Rotate left">Rot L</button>
      <button type="button" class="mp-btn mp-img-only" id="mp-rot-r" title="Rotate right">Rot R</button>
      <span class="spacer"></span>
      <button type="button" class="mp-btn mp-visual-only" id="mp-full" title="Fullscreen (F)">Full</button>
      <button type="button" class="mp-btn mp-video-only" id="mp-pip" title="Picture in picture">PiP</button>
    </div>
    <div class="mp-status-row"><span id="mp-status" class="mp-status">Ready.</span></div>
  </section>

  <aside class="mp-side mp-right" aria-label="Queue and sets">
    <div class="mp-head"><span>Queue</span><span id="mp-queue-count" class="mp-dim">0</span><span class="spacer"></span><button type="button" class="mp-mini" id="mp-export-m3u" title="Export the queue as an M3U playlist">Export M3U</button><button type="button" class="mp-mini" id="mp-save-queue" title="Save the queue as a playlist">Save as playlist</button><button type="button" class="mp-mini" id="mp-clear-queue" title="Empty the queue and stop">Clear</button></div>
    <div id="mp-queue" class="mp-list mp-queue" role="listbox" aria-label="Play queue"></div>
    <div id="mp-queue-empty" class="mp-empty">The queue is empty. Use Play list, Shuffle, or + on a file.</div>
    <div class="mp-head mp-head-sets"><span>Sets</span><span class="spacer"></span><button type="button" class="mp-mini" id="mp-import-pl" title="Import playlists from a JSON or M3U file">Import</button><button type="button" class="mp-mini" id="mp-export-pl" title="Export all sets as a JSON playlist file">Export</button><input type="file" id="mp-import-file" accept=".json,.m3u,.m3u8,application/json,audio/x-mpegurl,audio/mpegurl" hidden><button type="button" class="mp-mini" id="mp-new-set" title="Create a playlist, image set or video set">New set</button></div>
    <div id="mp-sets" class="mp-list mp-sets" role="listbox" aria-label="Saved sets"></div>
    <div id="mp-sets-empty" class="mp-empty">No playlists or sets yet. Use New set, or save the queue as a playlist.</div>
  </aside>

  <div id="mp-maker" class="mp-maker" hidden role="dialog" aria-modal="true" aria-label="Set maker">
    <div class="mp-maker-box">
      <div class="mp-head"><span id="mp-maker-title">New set</span><span class="spacer"></span><button type="button" class="mp-mini" id="mp-maker-cancel" aria-label="Close set maker" title="Close">x</button></div>
      <div class="mp-maker-row">
        <span class="mp-dim">Kind:</span>
        <button type="button" class="mp-btn mp-kind" data-kind="playlist">Playlist</button>
        <button type="button" class="mp-btn mp-kind" data-kind="images">Image set</button>
        <button type="button" class="mp-btn mp-kind" data-kind="videos">Video set</button>
      </div>
      <div class="mp-maker-row">
        <label class="mp-dim" for="mp-maker-name">Name:</label>
        <input id="mp-maker-name" class="mp-input" type="text" maxlength="48" autocomplete="off" spellcheck="false" placeholder="My playlist">
        <span id="mp-maker-count" class="mp-dim"></span>
      </div>
      <div id="mp-maker-files" class="mp-list mp-maker-list" aria-label="Files to include"></div>
      <div class="mp-maker-row"><span id="mp-maker-msg" class="mp-status mp-err"></span><span class="spacer"></span><button type="button" class="mp-btn mp-primary" id="mp-maker-save">Create set</button></div>
    </div>
  </div>
</div>`;

/**
 * Custom media player for the Media player tab: one reusable <video> (audio and video),
 * one <img>, Web Audio gain for volume up to 300%, playlists and image/video sets,
 * slideshow, loop modes, A-B loop, speed, shuffle, zoom/rotate/fit and fullscreen.
 * All lists use event delegation and textContent only; heavy DOM is never rebuilt on
 * every timeupdate (the seek bar is updated once per animation frame).
 */
export class MediaTab implements ToolController {
  readonly kind = 'media' as const;
  readonly title = 'Media player';

  private readonly panel = byId<HTMLElement>('tab-media');
  private readonly wrap: HTMLElement;
  private readonly filesEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly libCountEl: HTMLElement;
  private readonly queueEl: HTMLElement;
  private readonly queueCountEl: HTMLElement;
  private readonly queueEmptyEl: HTMLElement;
  private readonly setsEl: HTMLElement;
  private readonly setsEmptyEl: HTMLElement;
  private readonly video: HTMLVideoElement;
  private readonly image: HTMLImageElement;
  private readonly stageEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly idleEl: HTMLElement;
  private readonly audioCardEl: HTMLElement;
  private readonly audioNameEl: HTMLElement;
  private readonly seekEl: HTMLInputElement;
  private readonly timeEl: HTMLElement;
  private readonly volumeEl: HTMLInputElement;
  private readonly volumeLabelEl: HTMLElement;
  private readonly abLabelEl: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly loopBtn: HTMLButtonElement;
  private readonly shuffleBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly speedBtn: HTMLButtonElement;
  private readonly intervalBtn: HTMLButtonElement;
  private readonly fitBtn: HTMLButtonElement;
  private readonly pipBtn: HTMLButtonElement;
  private readonly makerEl: HTMLElement;
  private readonly makerNameEl: HTMLInputElement;
  private readonly makerFilesEl: HTMLElement;
  private readonly makerMsgEl: HTMLElement;
  private readonly makerSaveBtn: HTMLButtonElement;
  private readonly makerCancelBtn: HTMLButtonElement;
  private readonly makerCountEl: HTMLElement;
  private readonly makerKindBtns: HTMLButtonElement[];
  private readonly filterBtns: HTMLButtonElement[];

  private prefs: Prefs;
  private sets: MediaSet[];
  private files: TabMediaFile[] = [];
  private readonly fileByPath = new Map<string, TabMediaFile>();
  private filter: FilterKind = 'all';
  private queue: string[] = [];
  private queueIndex = -1;
  private currentPath: string | undefined;
  private currentKind: MediaKind | undefined;
  private url: string | undefined;
  private requestSeq = 0;
  private refreshSeq = 0;
  private readonly keyHandler = (e: KeyboardEvent): void => this.onKeyDown(e);
  private maker: MakerState | undefined;
  private slideTimer: ReturnType<typeof setTimeout> | undefined;
  private slidePlaying = false;
  private timeRaf = 0;
  private aPoint: number | undefined;
  private bPoint: number | undefined;
  private zoom = 1;
  private rotation = 0;
  private audioCtx: AudioContext | undefined;
  private gainNode: GainNode | undefined;
  private sourceNode: MediaElementAudioSourceNode | undefined;

  constructor(private readonly core: CoreApi) {
    this.prefs = loadPrefs();
    this.sets = loadSets();
    this.panel.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => this.panel.querySelector('#' + id) as T;
    this.wrap = q('mp-files').closest('.mp-wrap') as HTMLElement;
    this.filesEl = q('mp-files');
    this.emptyEl = q('mp-empty');
    this.libCountEl = q('mp-lib-count');
    this.queueEl = q('mp-queue');
    this.queueCountEl = q('mp-queue-count');
    this.queueEmptyEl = q('mp-queue-empty');
    this.setsEl = q('mp-sets');
    this.setsEmptyEl = q('mp-sets-empty');
    this.video = q<HTMLVideoElement>('mp-video');
    this.image = q<HTMLImageElement>('mp-image');
    this.stageEl = q('mp-stage');
    this.titleEl = q('mp-title');
    this.infoEl = q('mp-info');
    this.statusEl = q('mp-status');
    this.idleEl = q('mp-idle');
    this.audioCardEl = q('mp-audio-card');
    this.audioNameEl = q('mp-audio-name');
    this.seekEl = q<HTMLInputElement>('mp-seek');
    this.timeEl = q('mp-time');
    this.volumeEl = q<HTMLInputElement>('mp-volume');
    this.volumeLabelEl = q('mp-volume-label');
    this.abLabelEl = q('mp-ab-label');
    this.playBtn = q<HTMLButtonElement>('mp-play');
    this.loopBtn = q<HTMLButtonElement>('mp-loop');
    this.shuffleBtn = q<HTMLButtonElement>('mp-shuffle');
    this.muteBtn = q<HTMLButtonElement>('mp-mute');
    this.speedBtn = q<HTMLButtonElement>('mp-speed');
    this.intervalBtn = q<HTMLButtonElement>('mp-interval');
    this.fitBtn = q<HTMLButtonElement>('mp-fit');
    this.pipBtn = q<HTMLButtonElement>('mp-pip');
    this.makerEl = q('mp-maker');
    this.makerNameEl = q<HTMLInputElement>('mp-maker-name');
    this.makerFilesEl = q('mp-maker-files');
    this.makerMsgEl = q('mp-maker-msg');
    this.makerSaveBtn = q<HTMLButtonElement>('mp-maker-save');
    this.makerCancelBtn = q<HTMLButtonElement>('mp-maker-cancel');
    this.makerCountEl = q('mp-maker-count');
    this.makerKindBtns = Array.from(this.panel.querySelectorAll<HTMLButtonElement>('.mp-kind'));
    this.filterBtns = Array.from(this.panel.querySelectorAll<HTMLButtonElement>('.mp-filter'));

    this.bind();
    this.updatePrefsUi();
    this.renderLibrary();
    this.renderQueue();
    this.renderSets();
  }

  // ------------------------------------------------------------------ wiring

  private bind(): void {
    // The panel itself persists, so listeners are attached to its children once per instance.
    const click = (id: string, fn: () => void): void => {
      (this.panel.querySelector('#' + id) as HTMLButtonElement).addEventListener('click', fn);
    };
    for (const btn of this.filterBtns) {
      btn.addEventListener('click', () => {
        const f = btn.dataset.filter;
        if (f === 'all' || f === 'audio' || f === 'video' || f === 'image') {
          this.filter = f;
          this.renderLibrary();
        }
      });
    }
    this.filesEl.addEventListener('click', (e) => this.onLibraryClick(e));
    click('mp-play-list', () => this.queueVisible(false));
    click('mp-add-list', () => this.addVisibleToQueue());
    click('mp-shuffle-list', () => this.queueVisible(true));
    click('mp-refresh', () => void this.refreshLibrary());
    click('mp-prev', () => void this.stepQueue(-1));
    click('mp-next', () => void this.stepQueue(1));
    click('mp-play', () => this.togglePlay());
    click('mp-stop', () => this.stopPlayback());
    click('mp-loop', () => this.cycleLoop());
    click('mp-shuffle', () => this.toggleShuffle());
    click('mp-ab-a', () => this.setPoint('A'));
    click('mp-ab-b', () => this.setPoint('B'));
    click('mp-ab-clear', () => this.clearAb());
    click('mp-speed', () => this.cycleSpeed());
    click('mp-mute', () => this.toggleMute());
    click('mp-interval', () => this.cycleInterval());
    click('mp-zoom-in', () => this.changeZoom(0.25));
    click('mp-zoom-out', () => this.changeZoom(-0.25));
    click('mp-fit', () => this.toggleFit());
    click('mp-rot-l', () => this.rotateImage(-90));
    click('mp-rot-r', () => this.rotateImage(90));
    click('mp-full', () => this.toggleFullscreen());
    click('mp-pip', () => this.togglePip());
    this.pipBtn.disabled = typeof this.video.requestPictureInPicture !== 'function';
    click('mp-save-queue', () => this.saveQueueAsPlaylist());
    click('mp-clear-queue', () => this.clearQueue());
    click('mp-export-m3u', () => this.exportQueueM3u());
    click('mp-import-pl', () => (this.panel.querySelector('#mp-import-file') as HTMLInputElement).click());
    click('mp-export-pl', () => this.exportPlaylistsJson());
    const importFile = this.panel.querySelector('#mp-import-file') as HTMLInputElement;
    importFile.addEventListener('change', () => {
      const file = importFile.files?.[0];
      importFile.value = '';
      if (file) void this.importPlaylistFile(file);
    });
    click('mp-new-set', () => this.openMaker(undefined, { kind: 'playlist', name: `Playlist ${this.sets.filter((s) => s.kind === 'playlist').length + 1}`, paths: [] }));
    this.queueEl.addEventListener('click', (e) => this.onQueueClick(e));
    this.setsEl.addEventListener('click', (e) => this.onSetsClick(e));
    this.makerCancelBtn.addEventListener('click', () => this.closeMaker());
    this.makerSaveBtn.addEventListener('click', () => this.saveMaker());
    for (const b of this.makerKindBtns) {
      b.addEventListener('click', () => {
        const k = b.dataset.kind;
        if (this.maker && (k === 'playlist' || k === 'images' || k === 'videos')) {
          this.maker.kind = k;
          this.purgeMakerSelection();
          this.renderMaker();
        }
      });
    }
    this.makerFilesEl.addEventListener('change', (e) => {
      const t = e.target;
      if (!this.maker || !(t instanceof HTMLInputElement) || t.type !== 'checkbox' || !t.dataset.path) return;
      if (t.checked) this.maker.selected.add(t.dataset.path);
      else this.maker.selected.delete(t.dataset.path);
      this.updateMakerCount();
    });
    this.seekEl.addEventListener('input', () => this.onSeekInput());
    this.volumeEl.addEventListener('input', () => {
      this.prefs.volume = Math.max(0, Math.min(300, Math.round(Number(this.volumeEl.value) / 5) * 5));
      this.savePrefs();
      this.applyVolume();
    });
    this.video.addEventListener('loadedmetadata', () => this.updateTimeUi());
    this.video.addEventListener('durationchange', () => this.updateTimeUi());
    this.video.addEventListener('timeupdate', () => this.onTimeUpdate());
    this.video.addEventListener('play', () => this.onVideoPlay());
    this.video.addEventListener('pause', () => this.onVideoPause());
    this.video.addEventListener('ended', () => this.onEnded());
    this.video.addEventListener('error', () => {
      if (this.url && (this.currentKind === 'audio' || this.currentKind === 'video')) {
        this.setStatus("This format can't be played here. Try 'download' to open it on your computer.", true);
      }
    });
    this.video.addEventListener('click', () => this.togglePlay());
    this.video.addEventListener('dblclick', () => this.toggleFullscreen());
    this.image.addEventListener('load', () => {
      if (this.currentKind !== 'image') return;
      const dims = this.image.naturalWidth && this.image.naturalHeight ? ` | ${this.image.naturalWidth} x ${this.image.naturalHeight}` : '';
      this.infoEl.textContent = `image${dims} | ${formatBytes(this.currentSize())}`;
    });
    this.image.addEventListener('error', () => {
      if (this.url && this.currentKind === 'image') this.setStatus("This image couldn't be decoded by your browser.", true);
    });
    this.image.addEventListener('dblclick', () => this.toggleFit());
    this.panel.onkeydown = this.keyHandler;
  }

  private currentSize(): number {
    if (!this.currentPath) return 0;
    return this.fileByPath.get(this.currentPath)?.size ?? 0;
  }

  // ------------------------------------------------------------------ persistence

  private savePrefs(): void {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      /* preferences are best-effort */
    }
  }

  private saveSets(): void {
    try {
      localStorage.setItem(SETS_KEY, JSON.stringify(this.sets));
    } catch {
      this.setStatus('The sets could not be saved (browser storage is full or blocked).', true);
    }
  }

  // ------------------------------------------------------------------ status and labels

  private setStatus(text: string, err = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('mp-err', err);
  }

  private updatePlayLabel(): void {
    let label = 'Play';
    if (this.currentKind === 'image') label = this.slidePlaying ? 'Pause' : 'Play';
    else if (this.currentKind === 'audio' || this.currentKind === 'video') label = this.url && !this.video.paused && !this.video.ended ? 'Pause' : 'Play';
    this.playBtn.textContent = label;
  }

  private updateAbLabel(): void {
    if (this.aPoint !== undefined && this.bPoint !== undefined) this.abLabelEl.textContent = `A-B ${fmtTime(this.aPoint)}-${fmtTime(this.bPoint)}`;
    else if (this.aPoint !== undefined) this.abLabelEl.textContent = `A ${fmtTime(this.aPoint)}`;
    else this.abLabelEl.textContent = 'A-B off';
  }

  private updateLoopLabel(): void {
    this.loopBtn.textContent = `Loop: ${this.prefs.loop}`;
    this.loopBtn.classList.toggle('mp-active', this.prefs.loop !== 'off');
  }

  private updateShuffleLabel(): void {
    this.shuffleBtn.textContent = `Shuffle: ${this.prefs.shuffle ? 'on' : 'off'}`;
    this.shuffleBtn.classList.toggle('mp-active', this.prefs.shuffle);
  }

  private updatePrefsUi(): void {
    this.updateLoopLabel();
    this.updateShuffleLabel();
    this.speedBtn.textContent = `${this.prefs.speed}x`;
    this.intervalBtn.textContent = `Slide: ${this.prefs.slideMs / 1000}s`;
    this.fitBtn.textContent = `Fit: ${this.prefs.fitted ? 'on' : 'off'}`;
    this.fitBtn.classList.toggle('mp-active', this.prefs.fitted);
    this.volumeEl.value = String(this.prefs.volume);
    this.applyVolume();
  }

  private applyVolume(): void {
    const level = this.prefs.muted ? 0 : this.prefs.volume / 100;
    if (this.gainNode) {
      // With the Web Audio graph, the element stays at 100% and the gain node does the boost.
      this.video.volume = 1;
      this.gainNode.gain.value = level;
    } else {
      this.video.volume = Math.max(0, Math.min(1, level));
    }
    this.volumeEl.value = String(this.prefs.volume);
    this.volumeLabelEl.textContent = this.prefs.muted ? 'Muted' : this.prefs.volume > 100 ? `${this.prefs.volume}% boost` : `${this.prefs.volume}%`;
    this.muteBtn.textContent = `Mute: ${this.prefs.muted ? 'on' : 'off'}`;
    this.muteBtn.classList.toggle('mp-active', this.prefs.muted);
  }

  private ensureAudioGraph(): void {
    if (this.sourceNode) {
      if (this.audioCtx && this.audioCtx.state === 'suspended') void this.audioCtx.resume().catch(() => undefined);
      return;
    }
    try {
      if (typeof AudioContext === 'undefined') return;
      const ctx = new AudioContext();
      const source = ctx.createMediaElementSource(this.video);
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      this.audioCtx = ctx;
      this.sourceNode = source;
      this.gainNode = gain;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      this.applyVolume();
    } catch {
      /* no Web Audio: volume falls back to the element (max 100%) */
    }
  }

  private releaseUrl(): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  // ------------------------------------------------------------------ library

  private visibleFiles(): TabMediaFile[] {
    if (this.filter === 'all') return this.files;
    return this.files.filter((f) => f.kind === this.filter);
  }

  private renderLibrary(): void {
    const visible = this.visibleFiles();
    this.emptyEl.hidden = visible.length > 0;
    if (!visible.length) {
      this.emptyEl.textContent = this.files.length
        ? `No ${this.filter === 'image' ? 'image' : this.filter} files in the library.`
        : "No media here yet. Import audio, video or images with 'import'.";
    }
    this.libCountEl.textContent = `${visible.length} / ${this.files.length}`;
    for (const b of this.filterBtns) {
      const on = b.dataset.filter === this.filter;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const frag = document.createDocumentFragment();
    for (const f of visible) {
      const row = document.createElement('div');
      row.className = 'mp-item';
      row.dataset.path = f.path;
      if (f.path === this.currentPath) row.classList.add('active');
      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'mp-item-main';
      main.dataset.act = 'play';
      main.dataset.path = f.path;
      main.title = f.path;
      const name = document.createElement('span');
      name.textContent = f.name;
      const sub = document.createElement('small');
      sub.textContent = `${f.kind} | ${formatBytes(f.size)} | ${f.path.replace(/^\/home\/user\//, '')}`;
      main.append(name, sub);
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'mp-add';
      add.dataset.act = 'add';
      add.dataset.path = f.path;
      add.textContent = '+';
      add.title = 'Add to queue';
      add.setAttribute('aria-label', `Add ${f.name} to queue`);
      row.append(main, add);
      frag.append(row);
    }
    this.filesEl.replaceChildren(frag);
  }

  private updateLibraryActive(): void {
    for (const el of Array.from(this.filesEl.children)) {
      if (el instanceof HTMLElement) el.classList.toggle('active', el.dataset.path === this.currentPath);
    }
  }

  private onLibraryClick(e: MouseEvent): void {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]');
    if (!btn || !this.filesEl.contains(btn)) return;
    const path = btn.dataset.path;
    if (!path) return;
    if (btn.dataset.act === 'add') this.addToQueue(path);
    else void this.playNow(path);
  }

  private async refreshLibrary(): Promise<void> {
    const seq = ++this.refreshSeq;
    try {
      const files = await this.core.tabListMedia();
      if (seq !== this.refreshSeq) return;
      this.files = files;
    } catch {
      if (seq !== this.refreshSeq) return;
      // Keep the current library/queue/player visible; only report the failure.
      this.setStatus('Could not list your media files.', true);
      return;
    }
    this.fileByPath.clear();
    for (const f of this.files) this.fileByPath.set(f.path, f);
    const before = this.queue.length;
    if (before) this.queue = this.queue.filter((p) => this.fileByPath.has(p));
    if (this.currentPath && !this.fileByPath.has(this.currentPath)) {
      this.resetPlayerUi();
    } else if (this.currentPath) {
      this.queueIndex = this.queue.indexOf(this.currentPath);
    } else if (!this.queue.length) {
      this.queueIndex = -1;
    } else if (this.queueIndex >= this.queue.length) {
      this.queueIndex = -1;
    }
    this.renderLibrary();
    this.renderQueue();
    this.renderSets();
    if (this.queue.length !== before) this.setStatus('The library changed; missing queue items were removed.');
  }

  // ------------------------------------------------------------------ queue

  private addToQueue(path: string): void {
    if (this.queue.includes(path)) {
      this.setStatus('Already in the queue.');
      return;
    }
    this.queue.push(path);
    this.renderQueue();
    this.setStatus(`Added ${this.fileByPath.get(path)?.name ?? 'file'} to the queue.`);
  }

  private addVisibleToQueue(): void {
    let added = 0;
    const seen = new Set(this.queue);
    for (const f of this.visibleFiles()) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      this.queue.push(f.path);
      added++;
    }
    this.renderQueue();
    this.setStatus(added ? `${added} file${added === 1 ? '' : 's'} added to the queue.` : 'Nothing new to add.');
  }

  private queueVisible(shuffle: boolean): void {
    const list = this.visibleFiles().map((f) => f.path);
    if (!list.length) {
      this.setStatus('No media of this kind to play.', true);
      return;
    }
    if (shuffle) shuffleInPlace(list);
    this.slidePlaying = false;
    this.queue = list;
    this.queueIndex = 0;
    this.renderQueue();
    void this.select(0);
  }

  private async playNow(path: string): Promise<void> {
    if (!this.fileByPath.has(path)) return;
    this.slidePlaying = false;
    this.queue = [path];
    this.queueIndex = 0;
    this.renderQueue();
    await this.select(0);
  }

  private renderQueue(): void {
    this.queueCountEl.textContent = String(this.queue.length);
    this.queueEmptyEl.hidden = this.queue.length > 0;
    const frag = document.createDocumentFragment();
    this.queue.forEach((path, i) => {
      const f = this.fileByPath.get(path);
      const row = document.createElement('div');
      row.className = 'mp-q-item';
      if (i === this.queueIndex) row.classList.add('active');
      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'mp-q-main';
      main.dataset.qact = 'play';
      main.dataset.i = String(i);
      main.title = path;
      const label = document.createElement('span');
      label.textContent = `${String(i + 1).padStart(2, '0')}  ${f?.name ?? path.split('/').pop() ?? path}`;
      main.append(label);
      const act = (qact: string, text: string, title: string, disabled: boolean): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mp-q-act';
        b.dataset.qact = qact;
        b.dataset.i = String(i);
        b.textContent = text;
        b.title = title;
        b.disabled = disabled;
        return b;
      };
      row.append(main, act('up', '^', 'Move up', i === 0), act('down', 'v', 'Move down', i === this.queue.length - 1), act('rm', 'x', 'Remove from queue', false));
      frag.append(row);
    });
    this.queueEl.replaceChildren(frag);
  }

  private onQueueClick(e: MouseEvent): void {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-qact]');
    if (!btn || !this.queueEl.contains(btn)) return;
    const i = Number(btn.dataset.i);
    if (!Number.isInteger(i) || i < 0 || i >= this.queue.length) return;
    const act = btn.dataset.qact;
    if (act === 'play') void this.select(i);
    else if (act === 'up') this.moveQueueItem(i, -1);
    else if (act === 'down') this.moveQueueItem(i, 1);
    else if (act === 'rm') void this.removeQueueItem(i);
  }

  private moveQueueItem(i: number, delta: number): void {
    const j = i + delta;
    if (j < 0 || j >= this.queue.length) return;
    const tmp = this.queue[i]!;
    this.queue[i] = this.queue[j]!;
    this.queue[j] = tmp;
    if (this.queueIndex === i) this.queueIndex = j;
    else if (this.queueIndex === j) this.queueIndex = i;
    this.renderQueue();
  }

  private async removeQueueItem(i: number): Promise<void> {
    if (i < 0 || i >= this.queue.length) return;
    const wasCurrent = i === this.queueIndex;
    const wasPlaying = this.isActivelyPlaying();
    this.queue.splice(i, 1);
    if (!this.queue.length) {
      this.resetPlayerUi();
      this.renderQueue();
      this.setStatus('Queue is empty.');
      return;
    }
    if (i < this.queueIndex) this.queueIndex--;
    if (wasCurrent) {
      this.queueIndex = Math.min(i, this.queue.length - 1);
      this.renderQueue();
      await this.select(this.queueIndex, { autoplay: wasPlaying });
    } else {
      if (this.queueIndex >= this.queue.length) this.queueIndex = this.queue.length - 1;
      this.renderQueue();
    }
  }

  private clearQueue(): void {
    this.queue = [];
    this.queueIndex = -1;
    this.slidePlaying = false;
    this.resetPlayerUi();
    this.renderQueue();
    this.setStatus('Queue cleared.');
  }

  // ------------------------------------------------------------------ playback

  private pauseAndClear(): void {
    try {
      this.video.pause();
    } catch {
      /* ignore */
    }
    this.video.removeAttribute('src');
    try {
      this.video.load();
    } catch {
      /* ignore */
    }
  }

  private clearStage(): void {
    this.video.hidden = true;
    this.video.className = '';
    this.image.hidden = true;
    this.image.removeAttribute('src');
    this.image.alt = '';
    this.audioCardEl.hidden = true;
    this.idleEl.hidden = true;
  }

  private resetImageTransform(): void {
    this.zoom = 1;
    this.rotation = 0;
    this.image.style.transform = '';
    this.image.classList.remove('mp-img-zoomed');
  }

  private resetPlayerUi(): void {
    this.requestSeq++;
    this.clearSlideTimer();
    this.slidePlaying = false;
    this.releaseUrl();
    this.pauseAndClear();
    this.clearStage();
    this.resetImageTransform();
    this.currentPath = undefined;
    this.currentKind = undefined;
    this.queueIndex = -1;
    this.aPoint = undefined;
    this.bPoint = undefined;
    this.updateAbLabel();
    this.wrap.dataset.kind = 'none';
    this.idleEl.hidden = false;
    this.idleEl.textContent = DEFAULT_IDLE;
    this.titleEl.textContent = 'Nothing loaded';
    this.infoEl.textContent = '';
    this.seekEl.value = '0';
    this.timeEl.textContent = '0:00 / 0:00';
    this.updatePlayLabel();
    this.updateLibraryActive();
  }

  private async select(index: number, opts: { autoplay?: boolean } = {}): Promise<void> {
    const path = this.queue[index];
    if (!path) return;
    const autoplay = opts.autoplay !== false;
    const file = this.fileByPath.get(path);
    const seq = ++this.requestSeq;
    this.queueIndex = index;
    this.clearSlideTimer();
    this.releaseUrl();
    this.pauseAndClear();
    this.clearStage();
    this.resetImageTransform();
    this.currentPath = path;
    this.aPoint = undefined;
    this.bPoint = undefined;
    this.updateAbLabel();
    this.titleEl.textContent = file?.name ?? path.split('/').pop() ?? path;
    this.infoEl.textContent = '';
    this.seekEl.value = '0';
    this.timeEl.textContent = '0:00 / 0:00';
    this.setStatus('Opening...');
    this.updateLibraryActive();
    this.updatePlayLabel();
    let res: TabOpenMedia;
    try {
      res = await this.core.tabOpenMedia(path);
    } catch {
      res = { ok: false, error: 'The file could not be opened.' };
    }
    if (seq !== this.requestSeq) return;
    if (!res.ok) {
      this.currentKind = undefined;
      this.wrap.dataset.kind = 'none';
      this.idleEl.hidden = false;
      this.idleEl.textContent = res.error;
      this.setStatus(res.error, true);
      this.updatePlayLabel();
      this.renderQueue();
      return;
    }
    this.url = URL.createObjectURL(res.blob);
    this.currentKind = res.kind;
    this.wrap.dataset.kind = res.kind;
    this.idleEl.hidden = true;
    this.infoEl.textContent = `${res.kind} | ${formatBytes(file?.size ?? res.blob.size)} | ${res.mime}`;
    if (res.kind === 'image') {
      this.image.hidden = false;
      this.image.alt = res.name;
      this.image.src = this.url;
      this.applyImageTransform();
      this.setStatus(this.slidePlaying ? 'Slideshow playing.' : 'Image loaded. Press Play for a slideshow.');
      this.updatePlayLabel();
      if (this.slidePlaying) this.scheduleSlide();
    } else {
      this.slidePlaying = false;
      this.video.hidden = false;
      this.video.className = res.kind === 'audio' ? 'mp-audio-el' : '';
      if (res.kind === 'audio') {
        this.audioCardEl.hidden = false;
        this.audioNameEl.textContent = res.name;
      }
      this.video.src = this.url;
      this.video.playbackRate = this.prefs.speed;
      try {
        this.video.load();
      } catch {
        /* ignore */
      }
      this.setStatus(autoplay ? 'Loading...' : 'Ready. Press Play.');
      this.updatePlayLabel();
      if (autoplay) this.startMediaPlayback();
    }
    this.renderQueue();
    this.updateLibraryActive();
  }

  private startMediaPlayback(): void {
    if (this.currentKind !== 'audio' && this.currentKind !== 'video') return;
    this.ensureAudioGraph();
    try {
      const p = this.video.play();
      if (p && typeof p.then === 'function') {
        p.catch(() => this.setStatus('Press Play to start (autoplay was blocked).'));
      }
    } catch {
      this.setStatus('Press Play to start.');
    }
  }

  private togglePlay(): void {
    if (this.currentKind === 'image') {
      this.slidePlaying = !this.slidePlaying;
      if (this.slidePlaying) {
        this.setStatus('Slideshow playing.');
        this.scheduleSlide();
      } else {
        this.clearSlideTimer();
        this.setStatus('Slideshow paused.');
      }
      this.updatePlayLabel();
      return;
    }
    if (this.currentKind === 'audio' || this.currentKind === 'video') {
      if (this.video.paused || this.video.ended) {
        if (this.video.ended) this.video.currentTime = 0;
        this.startMediaPlayback();
      } else {
        this.video.pause();
      }
      return;
    }
    if (this.queue.length) void this.select(0);
    else this.queueVisible(false);
  }

  private stopPlayback(): void {
    if (this.currentKind === 'audio' || this.currentKind === 'video') {
      this.video.pause();
      try {
        this.video.currentTime = 0;
      } catch {
        /* ignore */
      }
      this.updateTimeUi();
      this.setStatus('Stopped.');
      this.updatePlayLabel();
    } else if (this.currentKind === 'image') {
      this.slidePlaying = false;
      this.clearSlideTimer();
      this.setStatus('Stopped.');
      this.updatePlayLabel();
    }
  }

  private isActivelyPlaying(): boolean {
    if (this.currentKind === 'image') return this.slidePlaying;
    if (this.currentKind === 'audio' || this.currentKind === 'video') return !!this.url && !this.video.paused && !this.video.ended;
    return false;
  }

  private async stepQueue(delta: number): Promise<void> {
    const n = this.queue.length;
    if (!n) return;
    let next = (this.queueIndex + delta + n) % n;
    if (delta > 0 && this.prefs.shuffle && n > 1) {
      do next = Math.floor(Math.random() * n);
      while (next === this.queueIndex);
    }
    await this.select(next);
  }

  private onEnded(): void {
    if (this.currentKind !== 'audio' && this.currentKind !== 'video') return;
    if (this.aPoint !== undefined && this.bPoint !== undefined) {
      this.video.currentTime = this.aPoint;
      this.startMediaPlayback();
      return;
    }
    if (this.prefs.loop === 'one') {
      this.video.currentTime = 0;
      this.startMediaPlayback();
      return;
    }
    const n = this.queue.length;
    if (n <= 1) {
      if (this.prefs.loop === 'all' && n === 1) {
        this.video.currentTime = 0;
        this.startMediaPlayback();
      } else {
        this.setStatus('Finished.');
        this.updatePlayLabel();
      }
      return;
    }
    if (this.prefs.shuffle) {
      let next: number;
      do next = Math.floor(Math.random() * n);
      while (next === this.queueIndex);
      void this.select(next);
      return;
    }
    if (this.queueIndex < n - 1) {
      void this.select(this.queueIndex + 1);
      return;
    }
    if (this.prefs.loop === 'all') {
      void this.select(0);
      return;
    }
    this.setStatus('Finished.');
    this.updatePlayLabel();
  }

  private onVideoPlay(): void {
    this.updatePlayLabel();
    if (this.currentKind === 'audio') this.setStatus('Playing audio.');
    else if (this.currentKind === 'video') this.setStatus('Playing video.');
  }

  private onVideoPause(): void {
    this.updatePlayLabel();
    if ((this.currentKind === 'audio' || this.currentKind === 'video') && this.url && !this.video.ended) this.setStatus('Paused.');
  }

  private onTimeUpdate(): void {
    if (this.currentKind !== 'audio' && this.currentKind !== 'video') return;
    if (this.aPoint !== undefined && this.bPoint !== undefined && this.video.currentTime >= this.bPoint - 0.02) {
      this.video.currentTime = this.aPoint;
    }
    if (this.timeRaf) return;
    this.timeRaf = requestAnimationFrame(() => {
      this.timeRaf = 0;
      this.updateTimeUi();
    });
  }

  private updateTimeUi(): void {
    const d = Number.isFinite(this.video.duration) ? this.video.duration : 0;
    const t = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    this.seekEl.value = d > 0 ? String(Math.round((t / d) * 1000)) : '0';
    this.timeEl.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
  }

  private onSeekInput(): void {
    if (this.currentKind !== 'audio' && this.currentKind !== 'video') {
      this.seekEl.value = this.currentKind ? this.seekEl.value : '0';
      return;
    }
    const d = this.video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    const t = (Number(this.seekEl.value) / 1000) * d;
    this.video.currentTime = Math.max(0, Math.min(d, t));
    this.timeEl.textContent = `${fmtTime(this.video.currentTime)} / ${fmtTime(d)}`;
  }

  // ------------------------------------------------------------------ loops, speed, volume, A-B

  private cycleLoop(): void {
    this.prefs.loop = this.prefs.loop === 'off' ? 'all' : this.prefs.loop === 'all' ? 'one' : 'off';
    this.savePrefs();
    this.updateLoopLabel();
    this.setStatus(`Loop: ${this.prefs.loop === 'off' ? 'off' : this.prefs.loop === 'all' ? 'all (wraps the queue and slideshow)' : 'one (repeats the current item)'}.`);
  }

  private toggleShuffle(): void {
    this.prefs.shuffle = !this.prefs.shuffle;
    this.savePrefs();
    this.updateShuffleLabel();
  }

  private cycleSpeed(): void {
    const i = SPEEDS.indexOf(this.prefs.speed);
    this.prefs.speed = SPEEDS[(i + 1) % SPEEDS.length]!;
    this.video.playbackRate = this.prefs.speed;
    this.savePrefs();
    this.speedBtn.textContent = `${this.prefs.speed}x`;
  }

  private cycleInterval(): void {
    const i = INTERVALS.indexOf(this.prefs.slideMs);
    this.prefs.slideMs = INTERVALS[(i + 1) % INTERVALS.length]!;
    this.savePrefs();
    this.intervalBtn.textContent = `Slide: ${this.prefs.slideMs / 1000}s`;
    if (this.slidePlaying && this.currentKind === 'image') this.scheduleSlide();
  }

  private toggleMute(): void {
    this.prefs.muted = !this.prefs.muted;
    this.savePrefs();
    this.applyVolume();
  }

  private nudgeVolume(delta: number): void {
    this.prefs.volume = Math.max(0, Math.min(300, this.prefs.volume + delta));
    if (delta > 0 && this.prefs.muted) this.prefs.muted = false;
    this.savePrefs();
    this.applyVolume();
  }

  private setPoint(which: 'A' | 'B'): void {
    if (this.currentKind !== 'audio' && this.currentKind !== 'video') {
      this.setStatus('A-B loop works on audio and video only.', true);
      return;
    }
    const t = this.video.currentTime;
    if (which === 'A') {
      this.aPoint = t;
      if (this.bPoint !== undefined && this.bPoint <= t + 0.1) this.bPoint = undefined;
      this.updateAbLabel();
      this.setStatus(`A set at ${fmtTime(t)}.`);
    } else {
      if (this.aPoint === undefined) {
        this.setStatus('Set A first.');
        return;
      }
      if (t <= this.aPoint + 0.05) {
        this.setStatus('B must be after A.');
        return;
      }
      this.bPoint = t;
      this.updateAbLabel();
      this.setStatus(`B set at ${fmtTime(t)}. Looping A-B.`);
    }
  }

  private clearAb(): void {
    this.aPoint = undefined;
    this.bPoint = undefined;
    this.updateAbLabel();
    this.setStatus('A-B loop cleared.');
  }

  // ------------------------------------------------------------------ slideshow and image tools

  private clearSlideTimer(): void {
    if (this.slideTimer !== undefined) {
      clearTimeout(this.slideTimer);
      this.slideTimer = undefined;
    }
  }

  private scheduleSlide(): void {
    this.clearSlideTimer();
    if (!this.slidePlaying || this.currentKind !== 'image') return;
    this.slideTimer = setTimeout(() => {
      this.slideTimer = undefined;
      this.advanceSlide();
    }, this.prefs.slideMs);
  }

  private advanceSlide(): void {
    if (!this.slidePlaying || this.currentKind !== 'image') return;
    const n = this.queue.length;
    if (n <= 1) {
      if (this.prefs.loop === 'off') {
        this.slidePlaying = false;
        this.updatePlayLabel();
        this.setStatus('Slideshow finished.');
      } else {
        this.scheduleSlide();
      }
      return;
    }
    if (this.prefs.shuffle) {
      let next: number;
      do next = Math.floor(Math.random() * n);
      while (next === this.queueIndex);
      void this.select(next);
      return;
    }
    if (this.queueIndex < n - 1) {
      void this.select(this.queueIndex + 1);
      return;
    }
    if (this.prefs.loop === 'all') {
      void this.select(0);
      return;
    }
    this.slidePlaying = false;
    this.updatePlayLabel();
    this.setStatus('Slideshow finished.');
  }

  private applyImageTransform(): void {
    this.image.style.transform = `scale(${this.zoom}) rotate(${this.rotation}deg)`;
    this.image.classList.toggle('mp-img-zoomed', !this.prefs.fitted || this.zoom !== 1);
  }

  private changeZoom(delta: number): void {
    if (this.currentKind !== 'image') return;
    this.zoom = Math.max(0.25, Math.min(8, Math.round((this.zoom + delta) * 100) / 100));
    this.applyImageTransform();
    this.setStatus(`Zoom ${Math.round(this.zoom * 100)}%.`);
  }

  private toggleFit(): void {
    if (this.currentKind !== 'image') return;
    this.prefs.fitted = !this.prefs.fitted;
    this.savePrefs();
    this.fitBtn.textContent = `Fit: ${this.prefs.fitted ? 'on' : 'off'}`;
    this.fitBtn.classList.toggle('mp-active', this.prefs.fitted);
    this.applyImageTransform();
  }

  private rotateImage(deg: number): void {
    if (this.currentKind !== 'image') return;
    this.rotation = ((this.rotation + deg) % 360 + 360) % 360;
    this.applyImageTransform();
    this.setStatus(`Rotated ${this.rotation} degrees.`);
  }

  private toggleFullscreen(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (this.currentKind !== 'image' && this.currentKind !== 'video') return;
    this.stageEl.requestFullscreen().catch(() => this.setStatus('Fullscreen was not allowed here.'));
  }

  private togglePip(): void {
    if (this.currentKind !== 'video') return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => undefined);
      return;
    }
    if (typeof this.video.requestPictureInPicture !== 'function' || !document.pictureInPictureEnabled) {
      this.setStatus('Picture-in-picture is not available here.');
      return;
    }
    this.video.requestPictureInPicture().catch(() => this.setStatus('Picture-in-picture needs a playing video.'));
  }

  // ------------------------------------------------------------------ sets and maker

  private isEligible(kind: SetKind, f: TabMediaFile): boolean {
    if (kind === 'images') return f.kind === 'image';
    if (kind === 'videos') return f.kind === 'video';
    return f.kind === 'audio' || f.kind === 'video';
  }

  private renderSets(): void {
    this.setsEmptyEl.hidden = this.sets.length > 0;
    const frag = document.createDocumentFragment();
    for (const s of this.sets) {
      const row = document.createElement('div');
      row.className = 'mp-set-item';
      const info = document.createElement('span');
      info.className = 'mp-set-info';
      info.textContent = `${SET_LABEL[s.kind]} - ${s.name} (${s.paths.length})`;
      info.title = `${SET_LABEL[s.kind]}: ${s.name}`;
      const mk = (sact: string, text: string, title: string): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mp-mini';
        b.dataset.sact = sact;
        b.dataset.id = s.id;
        b.textContent = text;
        b.title = title;
        return b;
      };
      row.append(info, mk('play', 'Play', 'Play this set'), mk('edit', 'Edit', 'Change name or files'), mk('del', 'x', 'Delete this set'));
      frag.append(row);
    }
    this.setsEl.replaceChildren(frag);
  }

  private onSetsClick(e: MouseEvent): void {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-sact]');
    if (!btn || !this.setsEl.contains(btn)) return;
    const id = btn.dataset.id;
    const set = this.sets.find((s) => s.id === id);
    if (!set) return;
    if (btn.dataset.sact === 'play') this.playSet(set);
    else if (btn.dataset.sact === 'edit') this.openMaker(set);
    else if (btn.dataset.sact === 'del') {
      if (!confirm(`Delete ${SET_LABEL[set.kind].toLowerCase()} '${set.name}'?`)) return;
      this.sets = this.sets.filter((s) => s.id !== set.id);
      this.saveSets();
      this.renderSets();
      this.setStatus(`Deleted ${SET_LABEL[set.kind].toLowerCase()} '${set.name}'.`);
    }
  }

  private playSet(set: MediaSet): void {
    const present = set.paths.filter((p) => this.fileByPath.has(p));
    if (!present.length) {
      this.setStatus(`None of the files in '${set.name}' are in the library any more.`, true);
      return;
    }
    this.queue = present;
    this.queueIndex = 0;
    this.slidePlaying = set.kind === 'images';
    this.renderQueue();
    const skipped = set.paths.length - present.length;
    void this.select(0).then(() => {
      if (skipped > 0 && this.currentPath) this.setStatus(`${skipped} file${skipped === 1 ? '' : 's'} in '${set.name}' were missing from the library.`);
    });
  }

  private saveQueueAsPlaylist(): void {
    if (!this.queue.length) {
      this.setStatus('The queue is empty. Add files first.', true);
      return;
    }
    const paths = this.queue.filter((p) => {
      const f = this.fileByPath.get(p);
      return f !== undefined && this.isEligible('playlist', f);
    });
    if (!paths.length) {
      this.setStatus('A playlist takes audio and video files; the queue only has images.', true);
      return;
    }
    const n = this.sets.filter((s) => s.kind === 'playlist').length + 1;
    this.openMaker(undefined, { kind: 'playlist', name: `Playlist ${n}`, paths });
  }

  private openMaker(editing: MediaSet | undefined, initial?: { kind: SetKind; name: string; paths: string[] }): void {
    const kind = editing?.kind ?? initial?.kind ?? 'playlist';
    const source = editing?.paths ?? initial?.paths ?? [];
    const selected = new Set<string>();
    for (const p of source) {
      const f = this.fileByPath.get(p);
      if (f && this.isEligible(kind, f)) selected.add(p);
    }
    this.maker = { editingId: editing?.id, kind, selected };
    this.makerNameEl.value = editing?.name ?? initial?.name ?? '';
    this.makerMsgEl.textContent = '';
    this.makerEl.hidden = false;
    this.renderMaker();
    this.makerNameEl.focus();
    this.makerNameEl.select();
  }

  private closeMaker(): void {
    this.maker = undefined;
    this.makerEl.hidden = true;
    this.makerMsgEl.textContent = '';
    this.playBtn.focus();
  }

  private purgeMakerSelection(): void {
    if (!this.maker) return;
    for (const p of [...this.maker.selected]) {
      const f = this.fileByPath.get(p);
      if (!f || !this.isEligible(this.maker.kind, f)) this.maker.selected.delete(p);
    }
  }

  private makerEligible(): TabMediaFile[] {
    if (!this.maker) return [];
    return this.files.filter((f) => this.isEligible(this.maker!.kind, f));
  }

  private selectedEligible(): string[] {
    if (!this.maker) return [];
    return this.files.filter((f) => this.isEligible(this.maker!.kind, f) && this.maker!.selected.has(f.path)).map((f) => f.path);
  }

  private updateMakerCount(): void {
    if (!this.maker) return;
    const eligible = this.makerEligible().length;
    this.makerCountEl.textContent = `${this.selectedEligible().length} of ${eligible} selected`;
  }

  private renderMaker(): void {
    const m = this.maker;
    if (!m) return;
    const label = SET_LABEL[m.kind];
    (this.panel.querySelector('#mp-maker-title') as HTMLElement).textContent = m.editingId ? `Edit ${label.toLowerCase()}` : 'New set';
    for (const b of this.makerKindBtns) {
      const on = b.dataset.kind === m.kind;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    this.makerSaveBtn.textContent = m.editingId ? 'Save set' : 'Create set';
    const eligible = this.makerEligible();
    const frag = document.createDocumentFragment();
    if (!eligible.length) {
      const empty = document.createElement('div');
      empty.className = 'mp-empty';
      empty.textContent = m.kind === 'images'
        ? 'No images in the library yet.'
        : m.kind === 'videos'
          ? 'No videos in the library yet.'
          : 'No audio or video in the library yet.';
      frag.append(empty);
    }
    for (const f of eligible) {
      const row = document.createElement('label');
      row.className = 'mp-maker-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.path = f.path;
      cb.checked = m.selected.has(f.path);
      const name = document.createElement('span');
      name.textContent = f.name;
      const small = document.createElement('small');
      small.textContent = `${f.kind} | ${formatBytes(f.size)}`;
      row.append(cb, name, small);
      frag.append(row);
    }
    this.makerFilesEl.replaceChildren(frag);
    this.updateMakerCount();
  }

  private saveMaker(): void {
    const m = this.maker;
    if (!m) return;
    const name = cleanName(this.makerNameEl.value);
    const paths = this.selectedEligible();
    if (!name) {
      this.makerMsgEl.textContent = 'Give the set a name.';
      this.makerNameEl.focus();
      return;
    }
    if (!paths.length) {
      this.makerMsgEl.textContent = 'Choose at least one file.';
      return;
    }
    const kept = JSON.stringify(this.sets);
    if (m.editingId) {
      const set = this.sets.find((s) => s.id === m.editingId);
      if (!set) {
        this.closeMaker();
        return;
      }
      set.name = name;
      set.kind = m.kind;
      set.paths = paths;
    } else {
      this.sets.push({ id: crypto.randomUUID(), name, kind: m.kind, paths, createdAt: Date.now() });
    }
    // Verify the new list can be stored before accepting it.
    try {
      localStorage.setItem(SETS_KEY, JSON.stringify(this.sets));
    } catch {
      this.sets = JSON.parse(kept) as MediaSet[];
      this.makerMsgEl.textContent = 'Could not save: browser storage is full or blocked.';
      return;
    }
    this.renderSets();
    this.closeMaker();
    this.setStatus(`Saved ${SET_LABEL[m.kind].toLowerCase()} '${name}' (${paths.length} file${paths.length === 1 ? '' : 's'}).`);
  }

  // ------------------------------------------------------------------ playlist import / export

  private mergeSets(imported: Array<{ name: string; kind: SetKind; paths: string[]; id?: string; createdAt?: number }>): number {
    const names = new Set(this.sets.map((s) => s.name.toLowerCase()));
    let added = 0;
    for (const s of imported) {
      if (this.sets.length >= 200) break;
      let name = cleanName(s.name) || 'Imported playlist';
      if (names.has(name.toLowerCase())) {
        let n = 2;
        const base = name;
        while (names.has(`${base} (${n})`.toLowerCase())) n++;
        name = `${base} (${n})`;
      }
      names.add(name.toLowerCase());
      const id = s.id && !this.sets.some((x) => x.id === s.id) ? s.id : crypto.randomUUID();
      this.sets.push({ id, name, kind: s.kind, paths: s.paths, createdAt: s.createdAt ?? Date.now() });
      added++;
    }
    if (added) {
      this.saveSets();
      this.renderSets();
    }
    return added;
  }

  private async importPlaylistFile(file: File): Promise<void> {
    if (file.size > 1024 * 1024) {
      this.setStatus('Playlist file is too large (limit 1 MB).', true);
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      this.setStatus('Could not read that playlist file.', true);
      return;
    }
    const lower = file.name.toLowerCase();
    const isJson = lower.endsWith('.json') || text.trimStart().startsWith('{');
    if (isJson) {
      const parsed = parseMediaSetsJson(text);
      if (!parsed.ok) {
        this.setStatus(parsed.error, true);
        return;
      }
      const added = this.mergeSets(parsed.sets);
      if (!added) {
        this.setStatus('No playlists were imported (the list is full or the file is empty).', true);
        return;
      }
      this.setStatus(`Imported ${added} playlist${added === 1 ? '' : 's'}${parsed.skipped ? ` (${parsed.skipped} skipped)` : ''}.`);
      return;
    }
    const fallback = file.name.replace(/\.[^.]+$/, '') || 'Imported playlist';
    const parsed = parseM3u(text, this.files, fallback);
    if (!parsed.ok) {
      this.setStatus(parsed.error, true);
      return;
    }
    const added = this.mergeSets([parsed.set]);
    if (!added) {
      this.setStatus('The set list is full; could not import the playlist.', true);
      return;
    }
    const missing = parsed.total - parsed.matched;
    this.setStatus(
      `Imported '${parsed.set.name}' (${parsed.matched} file${parsed.matched === 1 ? '' : 's'}${missing ? `; ${missing} not in your library` : ''}).`,
    );
  }

  private exportPlaylistsJson(): void {
    if (!this.sets.length) {
      this.setStatus('No playlists or sets to export yet.', true);
      return;
    }
    const blob = new Blob([buildMediaSetsJson(this.sets)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xzvac-playlists.json';
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.setStatus(`Exported ${this.sets.length} playlist${this.sets.length === 1 ? '' : 's'} to xzvac-playlists.json.`);
  }

  private exportQueueM3u(): void {
    if (!this.queue.length) {
      this.setStatus('The queue is empty. Add files first.', true);
      return;
    }
    const items = this.queue.map((path) => ({ path, name: this.fileByPath.get(path)?.name ?? path.slice(path.lastIndexOf('/') + 1) }));
    const blob = new Blob([buildQueueM3u(items)], { type: 'audio/x-mpegurl' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xzvac-queue.m3u';
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.setStatus(`Exported the queue (${items.length} entr${items.length === 1 ? 'y' : 'ies'}) to xzvac-queue.m3u.`);
  }

  // ------------------------------------------------------------------ keyboard and lifecycle

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.makerEl.hidden) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeMaker();
      }
      return;
    }
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === ' ' && tag === 'BUTTON') return; // let the focused button activate itself
    switch (e.key) {
      case ' ':
        e.preventDefault();
        this.togglePlay();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        void this.stepQueue(-1);
        break;
      case 'ArrowRight':
        e.preventDefault();
        void this.stepQueue(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.nudgeVolume(5);
        break;
      case 'ArrowDown':
        e.preventDefault();
        this.nudgeVolume(-5);
        break;
      case 'm':
      case 'M':
        this.toggleMute();
        break;
      case 'l':
      case 'L':
        this.cycleLoop();
        break;
      case 's':
      case 'S':
        this.toggleShuffle();
        break;
      case 'f':
      case 'F':
        this.toggleFullscreen();
        break;
      default:
        break;
    }
  }

  onShow(): void {
    this.panel.onkeydown = this.keyHandler;
    void this.refreshLibrary();
    if (this.currentKind === 'image' && this.slidePlaying) this.scheduleSlide();
  }

  onHide(): void {
    try {
      this.video.pause();
    } catch {
      /* ignore */
    }
    this.clearSlideTimer();
  }

  requestClose(): boolean {
    this.closeMaker();
    this.shutdown();
    this.queue = [];
    this.queueIndex = -1;
    this.filter = 'all';
    this.resetPlayerUi();
    this.renderQueue();
    this.renderLibrary();
    this.renderSets();
    this.setStatus('Ready.');
    return true;
  }

  focus(): void {
    if (!this.makerEl.hidden) this.makerNameEl.focus();
    else this.playBtn.focus();
  }

  shutdown(): void {
    if (this.panel.onkeydown === this.keyHandler) this.panel.onkeydown = null;
    this.clearSlideTimer();
    if (this.timeRaf) {
      cancelAnimationFrame(this.timeRaf);
      this.timeRaf = 0;
    }
    this.requestSeq++;
    this.refreshSeq++;
    this.releaseUrl();
    this.pauseAndClear();
    this.slidePlaying = false;
    this.wrap.dataset.kind = 'none';
    if (this.audioCtx && this.audioCtx.state === 'running') void this.audioCtx.suspend().catch(() => undefined);
  }
}
