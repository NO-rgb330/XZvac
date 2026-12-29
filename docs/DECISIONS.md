# XZvac decisions and spec notes

This file records where the implementation had to choose, where it differs from the
build prompt, and what is not covered. Section numbers refer to
`XZvac_Build_Prompt (1).md` (v3); sections 26–27 win over earlier sections.

## Build, dependencies and budgets

- **Runtime dependencies** are exactly those the spec names: `@xterm/xterm` 6.0.0,
  `@xterm/addon-webgl` 0.19.0, `@xterm/addon-fit` 0.11.0, `comlink` 4.4.2 and
  `@mlc-ai/web-llm` 0.2.89. Web LLM is only reached through a dynamic `import()` in a
  dedicated worker (`src/workers/llm.worker.ts`), so it is a separate lazy chunk and is not in
  the precache list.
- **Dev dependencies:** TypeScript 5.9.3, Vite 8.4.6, Vitest 5.1.2, `@playwright/test` 1.66.1
  and `@types/node` 26.6.12. `@types/node` is only for Node-side test/config typing (Playwright
  config, e2e helpers using `Buffer`/`node:fs`); `src/` does not use Node APIs.
- **Size budget (§4.5):** `scripts/size-budget.mjs` enforces 130 KB gzip for the main entry,
  40 KB for `core.worker`, 15 KB per lazy `cmd-*` chunk, 8 KB for `index.html` and 30 KB for the
  font file. Current build: main 125.1 KB, core worker 38.1 KB, largest lazy command chunk
  6.7 KB, `index.html` 5.8 KB, font 22.1 KB — all pass, and `npm run size` exits 1 if any fails.
  To fit the core worker under 40 KB, commands other than the beginner built-ins are loaded with
  dynamic `import()` (`load: () => import(...)` in `src/shell/registry.ts`), which also satisfies
  the "beginner commands in the core worker" rule. The tab UI (`cmd-workspace`, 4.9 KB gzip) and
  the tab helpers (`cmd-tabs-core`, 3.1 KB gzip) are lazy chunks as well, each within the 15 KB
  per-chunk limit. The CI workflow runs `npm run size` after the build.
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
- **`which` command:** listed in §14.3. It reports `built in (core worker)` or
  `lazy chunk (cmd-*.js)` using a `builtin` marker on loaders created by `statik()`; aliases
  come from the registry. `ver` is an alias of `version`; `log --commits` was added to the
  `log` flag spec so it is not rejected by flag parsing.
- **Raw command text:** `rawTokens` deliberately holds unquoted words (so `echo "hi there"`
  prints `hi there`). For commands that need the exact typed source, `Ctx.rawLine` carries the
  original text after the command word (quotes and spacing kept). `eval`, `trace <command>` and
  `download` use raw text appropriately; `eval` needed this so `fetch("https://…")` keeps its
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
- **Notepad tab:** lists text-like files under `/home/user` (extension or MIME; capped at 500),
  opens files up to 8 MB, opens files over 2 MB read-only, and saves through `replaceContent`
  (existing file) or `writeNewFile` (new file in `C:\home\user`). New names are validated and an
  existing name is refused with a message instead of overwriting. Discarding unsaved edits,
  reloading and closing a dirty tab use the browser confirm dialog. The old `notepad` command
  still uses the modal overlay.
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
  box drawing `─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼`, arrows `► ◄ ← → ↑ ↓`, `· — … × •`, the CP437 Latin-1
  glyphs `° º ª`, full block `█`, shades `░ ▒ ▓`, and double-line box characters
  `╔ ╗ ╚ ╝ ═ ║`. `bench image` no longer draws text on its synthetic sources. The `font.family`
  setting, `font consolas`, the BIOS "Font Family" item and the overlay's Consolas toggle are
  removed; `font <size|+n|-n>` only changes text size. `font vga` reports that the font is fixed;
  `font consolas` explains there is no other font.
- **New skull art:** `public/art/skull.txt` is the 16-row, 25-column skull from the supplied
  reference screenshot (`skull11.txt`), transcribed glyph by glyph and checked against the
  project's IBM VGA WOFF by template matching. The screenshot's block cursor hid one cell in
  row 6; it is rendered as `$` so the shading run stays intact. The art includes the CP437
  glyphs `ª º ° •`. `vite.config.ts` now inlines the art as plain monochrome text (the old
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
  Shadow style (41 columns x 6 rows, built from `█` plus `╔ ═ ╗ ║ ╚ ╝`, embedded statically in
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

- **`ping` wording (§14.3):** the sample says "Timing HTTPS requests to xzvac host (not an ICMP
  ping):". The command prints the actual origin, e.g. `Timing HTTPS requests to
  http://localhost:4173 (not an ICMP ping):`, because the origin is known and more specific. It
  never prints a TTL, uses `cache: 'no-store'` and a unique `?xz-ping=` query that the service
  worker bypasses, and reports `Failed:` lines for timeouts/non-2xx. The rest of the format
  (`Reply: status=200 time=…ms`, `Sent = …, Received = …, Lost = …`, min/max/average) follows
  the sample.
- **`summary` / `commit`:** rule-based walkthroughs and draft commit messages always work.
  Counts, file names and line ranges come from the diff engine (`src/lib/diff.ts`), never from
  the model. `unifiedDiff` emits leading and trailing context and a correct `@@` header.
  "Possible issues" is a mechanical rule check (added TODO/FIXME/HACK/XXX markers, `debugger`,
  `console.log(`, deletions, renames, binary or oversized files) with file:line references; it
  says so when nothing matched instead of claiming a deeper review. When the model is selected,
  downloaded and WebGPU is available, the walkthrough can come from the local model and is
  labelled "may be wrong".
- **Model choice:** default `coder-1.5b` = `Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC` (~870 MB);
  `small` = `Qwen2.5-0.5B-Instruct-q4f16_1-MLC` (~280 MB); `off` disables. Download consent is
  asked in `commit`; `model remove` clears the setting and deletes cached weights. The model
  path is implemented but was not exercised at runtime in this workspace (no ~870 MB download
  was made), so it is not claimed as verified.
- **`optimize` (§15.4):** candidates are JPEG, PNG and WebP over the size floors (JPEG ≥ 300 KB,
  PNG/WebP ≥ 500 KB), skipping files already marked compressed, animated PNG/WebP, GIF and SVG.
  Output is WebP quality 0.75 and is never resized. `--dry-run` encodes a random sample of up to
  six candidates and prints the estimate with the exact wording (`Now … -> about … (saves about
  …)`, the photo-details note, `Nothing was changed.`). A real run prints the loss note, asks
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
- **`bench` (§19.6, §27.4):** `write` prints the table header first, then rows, and labels chunk
  size, worker count, Chrome version and UTC date; sweep = chunks 64 KB/256 KB/1 MB × workers
  1/2/4, default 10 files × 1 MB per row (overridable with flags), with one discarded warm-up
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
  the tested Chrome, so the line says unavailable). `summary --count N` requires the downloaded
  model and WebGPU and is not part of the automated e2e run. `perf` lists the last stored
  benchmark name/time/first line.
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
- **`backup` / `download backup full` (§12.4):** a normal backup contains every file under
  `C:\home\user` plus `xzvac-manifest.json`; text-like types are deflated, already-compressed
  media are stored. `download backup full` adds all non-temp system files (logs, settings, saved
  BIOS/check reports), every blob referenced by a checkpoint under `blobs/<id>`, `manifest.json`,
  `meta/settings.json` and `meta/snapshots.json`. Temp output and the Web LLM weights in Cache
  Storage are excluded. Archives are streamed to an OPFS temp file in `xzvac/tmp`, then handed to
  the browser as a disk-backed `File`; ZIP64 is used when sizes reach 4 GB or the entry count
  reaches 65,535 (both writer and reader paths are unit-tested, the 65,540-entry case included).
- **`restore` (§12.5):** reads the central directory first, validates every entry name with
  `safeEntry`, strips the `home/user` prefix, skips the manifest and folder entries, shows the
  summary and file count, checks the total declared uncompressed size against free space, then
  asks (unless `-y`). Default target is `C:\home\user\restored-YYYY-MM-DD`; `--in-place` writes
  into `C:\home\user` and keeps existing files, naming collisions with `freeName` (`name (2).ext`)
  and reporting them. Each entry is read with a strict limit: inflated data larger than the
  declared size aborts that entry and stops the restore; CRC failures are reported per file.
  Requires uploads to be on for the tab (`fileupload true`).
- **`download <file> at <folder>` (§26.8):** the folder is where the file lives, not where it is
  copied to; `user/...` and `user\...` mean `C:\home\user\...` from any working folder. Without
  `at`, the current folder is searched. A missing file reports the searched folder and, when the
  name exists elsewhere under home, suggests the right `download … at …` line. A folder path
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

- **Unit (`npm test`, Vitest, 113 tests):** parser/tokenizer/rawTail/flags/switches,
  calculator, diff/stats/unified output/rename detection/possible issues, ZIP store+deflate
  round-trip, CRC/limit/corruption/unsupported-method errors, ZIP64 end records with 65,540
  entries, SHA-256 and CRC32 against platform implementations and boundary lengths, journal
  encoding/corruption/torn tails, replay planning and idempotence, name validation/freeName/
  cleanName/NFC, nano buffer editing/cut/paste/undo/redo/graphemes/wide chars/tabs/search,
  histograms, mutex/mapLimit/Batcher, Levenshtein suggestions, format helpers, path helpers and
  `launch` argument parsing.
- **End-to-end (`npm run e2e`, Playwright, 31 tests in real Chrome):** splash timing and layout
  (6-row ANSI Shadow logo lines, not covered by the skull, centred below it, 2 s delay, 1.5 s
  fade, opacity and colour checks, finite two-cycle glitch/scan animations, and the splash
  closing at about 5 s rather than looping), the isolation reload pass skipping the intro,
  banner + prompt + absence of window chrome, plain missing-API message, clean boot check, shell commands/help, upload gate and real file chooser
  imports, `findstr`/`hash`/`wc`/`head`/`tail`/`copy`/`ren`/`which`, `space`, `reset` prompt,
  `more` pager, `ping`, `nano` layout/edit/save/dirty prompt/search/undo, `notepad` overlay
  save/discard, preview dialog, image import/probe/thumbnail/convert/ascii/rotate, `optimize`
  dry-run/real run/trash empty/no-op, every benchmark except `summary`, `perf`,
  `commit -m`/`log --commits`/`summary`, backup ZIP contents verified by reading the downloaded
  archive in Node, restore into dated folder and `--in-place` collision rename, single-file,
  folder and `at <folder>` downloads, `eval` gating/confirm/quotes/worker context/CSP/errors,
  `trace`, `bios --quick`, `sysinfo`, `mount`, `fsck`, `net`, `log`, and full offline reload
  through the service worker. The tab tests cover: the `+` dropdown with its three tools, the
  non-closable command tab, the gap between the Command Prompt tab and the `+` button (>= 12 px;
  CSS is 18 px), adding/switching/closing tabs, `launch newtab` for all three tools plus its
  error messages, the Notepad tab (list, open, edit, Ctrl+S, new file, duplicate-name refusal,
  unsaved-change dialogs for close/cancel), the custom Media player tab and the Summariser tab
  (rule-based table, TODO/FIXME issue hint, custom message checkpoint, checkpoint list,
  command-line `log --commits` sees it, new change refreshes the summary).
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
- **Not automated here:** summary model download and generated text; `bench summary`; interactive
  `bios` setup; `share` clipboard; `update`; a real second-tab lock takeover UI (the Web Lock
  itself is in `src/boot/lock.ts`); fullscreen and picture-in-picture (browser UI not shown in
  headless Playwright); and real video decoding in the Media player - tests play real WAV audio
  and real PNG images, while the `.mp4` used for the video-set test is deliberately a tiny
  placeholder used only for classification, so the video decode path is shared with the tested
  `<video>` element but not exercised with a real encoded movie. GitHub Pages deployment is done
  by the workflow on push and was smoke-checked live, but is not part of the Playwright suite.

## Environment notes

- Chrome used for tests and samples: 159.0.6778.x (headless on Windows). The isolated context
  reports 10 GB of offered quota in fresh Playwright profiles, which is why sample outputs show
  10.0 GB rather than a larger disk.
- A dedicated e2e hook `window.__xzvac` (`ready`, `busy`, `text`, `screen`, `alt`, `activeTab`,
  `tabs`) is exposed by `src/main.ts` for the automated tests because the WebGL renderer keeps no
  text in the DOM. It is read-only and not used by any feature.
- `npm test` is limited to `tests/unit` via `vitest.config.ts`; otherwise Vitest would try to run
  the Playwright specs.
