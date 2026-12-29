# XZvac

XZvac is a cmd-styled terminal operating system that runs entirely in Chrome. Files, folders,
trash, checkpoints, backups and settings all live on your own computer (OPFS + IndexedDB); nothing
is uploaded, and the app keeps working offline after the first visit.

- **Splash:** the skull from the reference art (`skull11.txt`, 16 rows of monochrome CP437 text)
  with a short CRT reveal, RGB glitch copies and a hard scan sweep. The block-art wordmark
  `XZvac` (ANSI Shadow style, built from `█` and double-line box characters) sits underneath the
  skull, never covered by it, and fades in over 1.5 s starting 2 s after the skull appears.
  The glitch and scan bursts are finite (two cycles each) and the whole intro ends at the
  5-second mark, when the prompt appears.
- **Workspace:** the command line fills the whole tab; there is no window title bar, minimise,
  maximise or close button. A thin tab strip holds the **Command Prompt** tab (it cannot be
  closed), a `+` button with a small dropdown for **Notepad**, **Media player** and
  **Summariser**, and the `[uploads on]` badge. The `+` button sits 18 px apart from the
  Command Prompt tab so it is not cramped against it.
- **Tabs:**
  - **Notepad** - lists text files under `C:\home\user`, opens and edits them in place, saves
    existing files, creates new ones, shows cursor position, encoding and line endings, and opens
    files over 2 MB read-only. Unsaved changes are guarded when switching files or closing the tab.
  - **Media player** - a custom player for audio, video and images from the vault. The library
    filters by All / Audio / Video / Images and can play, append or shuffle the visible files into
    a queue (per-file `+`, reorder, remove, clear, save as playlist). Transport: Prev / Play-Pause
    / Next / Stop, seek bar with time, loop off / all / one, A-B loop, shuffle, speed
    0.25x-2x, mute, volume up to **300%** through a Web Audio gain node, fullscreen and
    picture-in-picture for video. Images get zoom, rotate, fit / actual size and a slideshow with
    a 1-10 s interval. A set maker creates, edits, plays and deletes playlists (audio + video),
    image sets and video sets. Preferences and sets persist in `localStorage`; the queue is kept
    while switching tabs, playback pauses when you leave the tab, and closing revokes object URLs
    and clears the queue.
  - **Summariser** - shows the rule-based change summary (files, counts, walkthrough, possible
    issues, suggested message) and checkpoints; you can type a message and save a checkpoint
    without returning to the command line.
  - The same tools can be opened from the command line with
    `launch newtab notepad`, `launch newtab media player` or `launch newtab summariser`.
- **Independent verify worker, BIOS and recovery box:** `verify` runs in a small separate worker
  (`verify.worker`) that checks that the browser features work, that every file in the service
  worker's precache list is fetched (cache or network, including a check of the resources the page
  loaded), and that all filesystem data is intact (IndexedDB index, OPFS blobs and sizes,
  checkpoints, journal checksums, recorded SHA-256 hashes). `check` runs the classic browser
  checks in that worker, and the BIOS POST / setup utility (`bios`) runs there too. A single
  background self-check runs 4.5 s after the prompt and stays silent unless something is broken.
  When XZvac reports an error (fatal start, core-worker failure, an unexpected error, a failed
  self-check) a centred recovery box appears that accepts exactly one command, `launch help`,
  which runs the self-check and shows recovery steps. The normal command prompt refuses
  `launch help` - it is not a command there.
- **Font:** every piece of text in XZvac - terminal, tabs, menus, buttons, editors, dialogs and
  splash - uses the IBM VGA 8x16 face. There is no other UI font; `font` only changes the text
  size.
- **Files:** `dir`, `cd`, `copy`, `move`, `md`, `del`, `trash`/`undelete`, `type`, `more`,
  `findstr`, `search`, `tree`, `size`, `space`, `info`, `stat`.
- **Editing:** `nano` (in-terminal, alternate screen, grapheme-aware, undo/redo ranges, drafts),
  `notepad` (the classic overlay editor), `start` previews.
- **Media commands:** `probe`, `thumbnail`, `convert` (WebP/JPEG/PNG), `rotate`, `ascii`,
  `optimize` (`--dry-run`, `-y`, and optional idle reclaim with `optimize.auto on`).
- **Checkpoints and words:** `summary`, `commit`, `log --commits`, `diff`, `check`, `bios`,
  `fsck`, `backup`, `restore`, `download`.
- **Network and safety:** `ping` times same-origin HTTPS requests and says it is not ICMP;
  uploads are off in every tab until `fileupload true`; `share` refuses HTML/SVG; `eval` only
  after `debug on`, in a disposable worker with its own CSP.
- **Speed tools:** `bench` (write sweep, read, image, cat, tree, memory, boot, summary model) and
  `perf`/`memory`/`trace`, with real measurements only.

The full command list is in [docs/COMMANDS.md](docs/COMMANDS.md). Design decisions, spec
disagreements and known gaps are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Run it locally

Requires Node 22+ (built and tested with Node 26) and Google Chrome.

```powershell
npm install
npm run build      # tsc --noEmit && vite build && inject precache list into dist/sw.js
npm run preview    # serves dist on http://localhost:4173 with COOP/COEP headers
```

Open `http://localhost:4173/` in Chrome. Opening `index.html` straight from disk does not work:
XZvac needs a web origin (https or localhost) for OPFS, workers, the service worker and the
cross-origin isolation headers it adds through its service worker.

The first visit installs the merged service worker; after that the app boots with the network off.

### Checks

```powershell
npm test           # 117 Vitest unit tests (parser, calc, diff, zip/ZIP64, SHA-256, CRC32, journal/recovery, names, nano buffer, launch parsing, verify formatting, helpers)
npm run e2e        # 40 Playwright tests in real Chrome against a fresh build + preview (about 5 minutes)
npm run size       # gzip budgets from section 4.5; fails the build when any chunk is over
npm run build      # type-checks src and tests, builds, injects the precache list
```

`npm run e2e` rebuilds the app and starts `vite preview` on port 4173 itself, so that port must be
free. Playwright uses the installed Chrome channel (`channel: 'chrome'`), not a downloaded browser.

### Deployed to GitHub Pages

- Repository: <https://github.com/NO-rgb330/XZvac>
- Live app: <https://no-rgb330.github.io/XZvac/>

Every push to `main` runs `.github/workflows/deploy.yml`: `npm ci`, `npm test`, `npm run build`,
`npm run size`, upload `dist`, deploy to GitHub Pages. Pages is enabled for the repository with
"GitHub Actions" as the source. `vite.config.ts` uses `base: './'` and the service worker is
registered relative to the page, so the project-site subpath works without changes.

On a first visit GitHub Pages itself does not send COOP/COEP headers; the service worker adds them
and the page reloads once while the splash is showing, after which `crossOriginIsolated` is true.
That one-time reload skips the intro (the first pass already played it, capped at 5 s), so the
splash is never replayed in a loop.

## Size budget

Measured by `npm run size` after the current build (section 4.5 limits):

| File | Gzip | Limit |
|---|---|---|
| `assets/index-*.js` (main entry) | 126.0 KB | 130 KB |
| `assets/core.worker-*.js` | 38.2 KB | 40 KB |
| lazy `assets/cmd-*.js` chunks | largest 10.2 KB (`cmd-media-tab`) | 15 KB each |
| `assets/cmd-workspace-*.js` (tab strip + Notepad / Summariser UI) | 4.0 KB | 15 KB |
| `assets/cmd-media-tab-*.js` (custom Media player, lazy) | 10.2 KB (+ 1.6 KB CSS) | 15 KB |
| `assets/cmd-verify-client-*.js` / `cmd-recovery-*.js` (lazy helpers) | 1.6 KB / 1.9 KB | 15 KB |
| `assets/cmd-tabs-core-*.js` (tab helpers in core) | 3.1 KB | 15 KB |
| `assets/verify.worker-*.js` (independent verify worker + BIOS) | 16.1 KB | 20 KB (guard added here) |
| `index.html` (inline CSS, splash markup) | 5.5 KB | 8 KB |
| `fonts/IBM_VGA_8x16.woff` | 22.1 KB | 30 KB |

The build and the CI workflow run `npm run size`; it exits non-zero when a limit is exceeded.

## Measured sample

One real run on this build line on 2026-12-29, Chrome 159 (headless, 16 logical cores, Windows,
`vite preview`), is recorded below. Numbers depend on the machine, disk and browser load; run
`bench` yourself for yours. Every result line names the chunk size, worker count, Chrome version
and UTC date or time.

```text
$ bench write --files 20 --size 5MB --workers 4
 chunk    workers   files/s    MB/s    p50 ms    p99 ms
 256 KB          4       56.0   279.8     67.48     88.57
  Write: 20 files x 5 MB. Random data, warm-up discarded, temporary files removed.
  Chrome 159.0.0.0 · 2026-12-29 07:58 UTC

$ bench read --files 20 --size 1MB --workers 4
Read 20 files x 1 MB (chunk 256 KB, 4 workers)
  files/s    MB/s    p50 ms    p99 ms
    851.6   851.6      4.61      5.36
  Files were created first (not timed); one warm-up read was discarded; all output removed afterwards.
  Chrome 159.0.0.0 · 2026-12-29 07:58 UTC

$ bench cat
cat path: readFirstLines, the same function cat/type uses (5,000-line print limit, 64 KB -> 4 MB slice growth)
  lines       bytes   cold ms   warm ms
     20        1480      0.42      0.33
    100        7400      0.53      0.34
    500       37000      0.38      0.42
  10000      740000      3.38      4.01

$ bench tree --files 10000
Tree: an in-memory tree of 10,000 entries (same Tree class and walker; no disk reads are involved)
  10,100 lines, 10,000 files, 100 folders
  walk 1.1 ms (warm-up discarded) · first screen 0.07 ms · budget: first screen under 500 ms
  The 5,000-line viewer limit and the terminal writer are not part of this number.
  Building the in-memory tree itself took 7.2 ms (not counted).

$ bench memory --files 10000
Memory benchmark: added 10,000 entries (folders, so no blobs were written) under C:\system\bench in 270 ms
  Whole origin (page + workers) 15.4 MB (measureUserAgentSpecificMemory, measured now)
  Core JS heap                  unavailable in this worker

$ bench image --count 10 --max-dim 1920 --quality 0.75 --workers 4
Image benchmark: 10 images (source 1920x1080, max 1920, WebP quality 0.75, 4 workers)
 decode ms/img   draw ms/img   encode ms/img   write ms/img   total p50   total p99
      133.58           0.26          219.43           4.38      389.72      409.39
  10.1 images/s · 0.27 MB/s written · average output 27.7 KB (2074k pixels)
  Synthetic source images drawn in memory; webp files went to C:\system\bench and were removed. Warm-up was not skipped here because the first image includes real decoder setup.
```

No other performance claims are made. The splash is decorative and is not part of the startup
measurement shown by `perf`/`version`; `perf` measures readiness (which now includes playing the
5 s intro before the prompt is shown).

## Honest limits

- **Summary model:** the optional `Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC` model (about 870 MB, from
  Hugging Face, only after you agree and only with WebGPU) is implemented and loaded lazily in a
  dedicated worker. It was **not downloaded or run** while building this workspace, so the
  model-generated walkthrough/commit message path and `bench summary` have not been exercised at
  runtime here. Everything rule-based (`summary`, `commit` draft messages, the Summariser tab)
  works without it and is covered by tests.
- **Media scope:** image conversion (`convert`) handles JPEG, PNG and WebP (AVIF is not offered
  because Chrome cannot encode it through canvas); there is no video or audio transcoding. The
  Media player tab plays whatever Chrome itself can decode (MP4/WebM/OGG audio and video, WAV,
  MP3, images) from `blob:` URLs; unsupported codecs show a clear message.
- **Verify scope:** `verify` checks the stored metadata, the blob files and their recorded sizes,
  checkpoint references, the journal checksums and any SHA-256 hashes recorded with `hash`; it
  reads blobs for hashing only when a file has a recorded hash. It reports problems and never
  repairs anything (`fsck --repair` does that). The precache check trusts the list embedded in
  `sw.js` (now cached by the service worker itself so the check works offline) and falls back to
  fetching a file when it is missing from the cache.
- **No encryption at rest:** files and checkpoints are not encrypted; anyone using this Chrome
  profile can open them. Clearing Chrome's site data deletes them, so keep backups.
- **Not every UI path has an automated test:** covered by Playwright are boot/splash timing and the
  ANSI Shadow logo placement, the plain missing-API message, shell commands and uploads, `nano`,
  the overlay `notepad`, previews, the pager, image/media commands, `optimize`, the benchmarks
  (except `summary`), backup/restore/download, `eval` and its worker CSP, `check`, `bios --quick`,
  `ping`, offline boot through the service worker, the tab strip spacing and `launch newtab`, the
  Notepad tab, the custom Media player (queue, transport, speed, loop, shuffle, A-B loop,
  volume/mute, image zoom/rotate/fit and slideshow) with its playlist / image-set / video-set
  maker and persistence, the Summariser tab, `verify` (works, fetched files, filesystem data,
  plus detecting a deleted blob and reporting it as a failure), `check`, the BIOS POST and setup
  screens including saving a setting with F10 through the core, `--quick`, `--setup`, quitting at
  POST, the recovery box (only `launch help` accepted, run against a simulated error and a fatal
  missing-API start, `launch help` refused in the normal prompt) and the silent background
  self-check. `share` clipboard links, `update` (waiting service worker), checkpoint drafts with
  a downloaded model, and fullscreen / picture-in-picture in the player (browser UI that headless
  Playwright does not show) were not run end to end. (The GitHub Pages deployment itself runs
  through the workflow and is smoke-checked at the live URL.)

## Layout

```text
index.html            CSP, VGA-only CSS, tab strip, splash (skull + ANSI Shadow logo), tool tabs, overlays
public/               service worker, eval worker, skull art, icons, manifest, font
src/main.ts           xterm, line editor, splash timing, MainApi implementation, lazy workspace loader
src/ui/workspace.ts   tab strip + Notepad and Summariser tab controllers; lazy-loads the media tab
src/ui/media-tab.ts   custom Media player, queue and set maker (own lazy chunk + media-player.css)
src/ui/tool.ts        ToolController interface shared by the tab controllers
src/ui/recovery.ts    recovery box (only `launch help`), lazy-loaded with its own styles
src/workers/verify.worker.ts  independent verify worker: checks, fetched files, storage scan, BIOS
src/boot/verify-client.ts      lazy main-thread client for the verify worker (timeouts + restart)
src/shell/verify-format.ts     verify/BIOS result shapes and plain-text formatting
src/bios/             POST, setup, checks and run flow (run inside the verify worker)
src/shell/            parser, registry, executor, core worker, protocol, perf, importer, io pool, tabs-core
src/vfs/              journal, recovery, OPFS/IndexedDB storage, quota, tree, text cache, names
src/commands/         beginner, media and Phase 6 commands (+ launch); advanced/ has the rest
src/workers/          io, image, regex, llm workers
src/media/            sniffing, probing, image pool
src/lib/              zip/ZIP64, SHA-256, CRC32, diff, calc, pool, histogram, levenshtein
src/boot/, src/bios/  splash, capability checks, service worker, lock, idle governor, POST/setup/checks
src/terminal/, src/ui/ xterm setup, writer, line editor, nano buffer, preview, notepad overlay, upload gate
scripts/              precache injection, size budget, icon generator
tests/unit/, tests/e2e/ Vitest and Playwright suites
docs/                 DECISIONS.md, COMMANDS.md
```
