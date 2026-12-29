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
  font file. Current build: main 124.5 KB, core worker 37.8 KB, largest lazy command chunk
  6.7 KB, `index.html` 3.2 KB, font 22.1 KB — all pass, and `npm run size` exits 1 if any fails.
  To fit the core worker under 40 KB, commands other than the beginner built-ins are loaded with
  dynamic `import()` (`load: () => import(...)` in `src/shell/registry.ts`), which also satisfies
  the "beginner commands in the core worker" rule. The CI workflow runs `npm run size` after the
  build.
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
  `applySetting`, `runEval`, `notify`, `measureMemory`, `getDraft`/`saveDraft`/`clearDraft`
  (localStorage keys `xzvac:nano:<name>`), `setUnsaved`, `shareLink`, `applyUpdate`, `reload`.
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

- **Unit (`npm test`, Vitest, 110 tests):** parser/tokenizer/rawTail/flags/switches,
  calculator, diff/stats/unified output/rename detection/possible issues, ZIP store+deflate
  round-trip, CRC/limit/corruption/unsupported-method errors, ZIP64 end records with 65,540
  entries, SHA-256 and CRC32 against platform implementations and boundary lengths, journal
  encoding/corruption/torn tails, replay planning and idempotence, name validation/freeName/
  cleanName/NFC, nano buffer editing/cut/paste/undo/redo/graphemes/wide chars/tabs/search,
  histograms, mutex/mapLimit/Batcher, Levenshtein suggestions, format helpers and path helpers.
- **End-to-end (`npm run e2e`, Playwright, 24 tests in real Chrome):** splash + banner + prompt,
  plain missing-API message, clean boot check, shell commands/help, upload gate and real file
  chooser imports, `findstr`/`hash`/`wc`/`head`/`tail`/`copy`/`ren`/`which`, `space`, `reset`
  prompt, `more` pager, `ping`, `nano` layout/edit/save/dirty prompt/search/undo, `notepad`
  overlay save/discard, preview dialog, image import/probe/thumbnail/convert/ascii/rotate,
  `optimize` dry-run/real run/trash empty/no-op, every benchmark except `summary`, `perf`,
  `commit -m`/`log --commits`/`summary`, backup ZIP contents verified by reading the downloaded
  archive in Node, restore into dated folder and `--in-place` collision rename, single-file,
  folder and `at <folder>` downloads, `eval` gating/confirm/quotes/worker context/CSP/errors,
  `trace`, `bios --quick`, `sysinfo`, `mount`, `fsck`, `net`, `log`, and full offline reload
  through the service worker.
- **Not automated here:** summary model download and generated text; `bench summary`; interactive
  `bios` setup; `share` clipboard; `update`; a real second-tab lock takeover UI (the Web Lock
  itself is in `src/boot/lock.ts`). GitHub Pages deployment is done by the workflow on push and
  was smoke-checked live, but is not part of the Playwright suite.

## Environment notes

- Chrome used for tests and samples: 159.0.6778.x (headless on Windows). The isolated context
  reports 10 GB of offered quota in fresh Playwright profiles, which is why sample outputs show
  10.0 GB rather than a larger disk.
- A dedicated e2e hook `window.__xzvac` (`ready`, `busy`, `text`, `screen`, `alt`) is exposed by
  `src/main.ts` for the automated tests because the WebGL renderer keeps no text in the DOM. It
  is read-only and not used by any feature.
- `npm test` is limited to `tests/unit` via `vitest.config.ts`; otherwise Vitest would try to run
  the Playwright specs.
