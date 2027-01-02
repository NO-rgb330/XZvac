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
  closed), a `+` button with a small dropdown for **IDE**, **Media player**, **Summariser**
  and **Hex Analyser**, and the `[uploads on]` badge. The `+` button sits 18 px apart from the
  Command Prompt tab so it is not cramped against it, and every tab has an 8 px gap between its
  icon/logo and label.
- **Tabs:**
  - **IDE** (renamed from Notepad) - a GitHub-style, multi-repository workspace built into the
    tab; the browser tab title is simply **XZvac**. Up to **1000 repositories** can be created (the default `home` repository maps to `C:\home\user`, and
    other repositories are folders under `C:\home\user\repos\<name>`; folders created there from
    the command line are adopted automatically). The left sidebar searches repositories and lists
    saved builds; the repository header shows name, description, star, branch selector,
    New branch, Add file / Add folder / Upload and Duplicate / Delete repository buttons (all local). Sections are **Code** (file tree with nested
    folders, New file, New folder, Rename, Delete, Refresh, file filter, README preview, About
    panel with languages and recent commits), **Issues** (open/closed filters, labels, comments,
    close/reopen), **Pull requests** (branch head -> base, changed files and stats, comments,
    merge/close/reopen), **Commits** (history with per-file stats and archived before/after diff
    previews), **Actions** (local Checks workflow: README, conflict markers, secrets, TODO markers,
    large files, files scanned) and **Releases** (tags, notes, target commit). The Code file
    toolbar has Copy (Ctrl+C), Paste (Ctrl+V), Move, Rename (F2), Delete (Del),
    Undo (Ctrl+Z), Redo (Ctrl+Y), Refresh and a segmented clickable breadcrumb; the tree is
    virtualised (only the visible window of rows exists in the DOM and cached rows update in
    place), supports Ctrl/Cmd+click multi-select, Shift+click ranges, Ctrl+A, Escape to clear
    selection and drag-and-drop moving onto folders or the root; Ctrl+P focuses the file filter
    and Escape clears
    filters. There is no Settings page and no visibility/public/private concept: everything is
    local-only. Pasting a file or folder into a folder that already has that name creates a
    unique "copy" name instead of overwriting; copy and paste also work across repositories.
    File operations batch recursive copies/moves into single VFS applies; deletes are soft deletes
    kept in a hidden undo area, and Undo/Redo restores up to 30 operations per repository. The
    editor has an inline **Preview** pane (rendered Markdown or safe first-lines preview, live
    while typing small files). Non-text and binary files still appear in the tree and can be
    selected, renamed, moved, copied and deleted; clicking one shows why it cannot open in the
    editor without blocking tree actions. Issues/PRs/Commits/Actions/Releases metadata loads lazily only when
    its tab opens; Shiki token arrays are cached per language+text window; and per-repo file counts
    are cached in `ide.state.v1` keyed by the persisted VFS revision.
    Saving is still direct to the VFS (`Ctrl+S`), and **Commit changes** records the working
    tree on the current branch; branches can be created/switched and merged through pull requests.
    The smart file system classifies each file from its extension, well-known filename or content
    sample (75 languages, plain text fallback) and loads only the matching Shiki grammar on demand.
    Syntax highlighting runs locally and offline through the **Oniguruma WASM** engine; the Shiki
    runtime, engine and each grammar are lazy chunks, no grammar is precached, and fetched
    grammars are runtime-cached by the service worker. Files up to 2 MB use the native textarea
    overlay editor; larger files (up to 64 MB) switch to a virtualised line editor built for
    20-35 MB documents: only the visible window is tokenised and rendered, with a scaled sizer
    for deep scroll ranges, horizontal chunking for very long lines, selection/caret overlays,
    undo/redo, clipboard, word/line/page movement, `Tab`/`Shift+Tab` indent, find/replace and
    go-to-line (`Ctrl+F`, `Ctrl+H`, `Ctrl+G`). The footer shows language, cursor position, encoding
    and line endings; unsaved changes are guarded when switching files, repositories or closing
    the tab. The old `notepad` command still opens the modal overlay editor, now with
    multiple document tabs (`+` / Ctrl+T new untitled, `Open` existing file, per-tab dirty
    state, Ctrl+S, overlay stays open while other tabs remain).
  - **IDE Review / Insights** - a new **Review** section in the IDE runs a deterministic offline rule
    scanner against the working tree, a selected file, a branch vs main, the latest commit or the
    latest pull request. Findings carry rule IDs, severity, confidence, path:line, redacted evidence
    and a suggestion (secrets, eval/dynamic code, shell/SQL injection, unsafe HTML, weak crypto,
    insecure HTTP, merge markers, invalid JSON, unbalanced brackets, swallowed errors, loose
    equality, leftover debug output, loose type escapes, TODO markers, long functions, deep
    nesting, duplicate blocks, large files). Findings have stable fingerprints (line-independent)
    so scans report **new / fixed / still present / improved / worsened** and a deterministic risk
    score. Each finding can be opened at its line, suppressed with a local reason (shown via
    **Suppressed** and restorable with Unsuppress), or turned into an issue that stores the
    finding origin. Issues show **Fix evidence** (open / verified / likely / unverified /
    regressed): linked commit messages such as `Fix ... (#1)` or `Closes #1`, removed findings,
    regression tests changed and passing Checks runs are combined into a concrete evidence
    summary. Commit detail and pull request detail show a compact review brief (risk, counts,
    fixed/new findings and linked issue evidence). The Summariser's checkpoint summary now also
    includes a **Review scan** section comparing before/after findings and risk. Since v1.0.15 the
    scanner adds semantic-lite rules (broken relative imports, unawaited promises, unguarded
    null/undefined lookups, unreachable code, missing returns, unclosed resources, await in
    loops), cross-file change insights (line stats, added/removed API exports, files importing
    changed modules, routes, environment variables, manifest/lockfile notes), commit-range
    comparison (`from..to`), review history/trends in `ide.state.v1`, a **strong** evidence level
    for closed issues with concrete proof but no test/check, and a PR **merge gate** that blocks
    merging new/worsened error findings and regressed linked issues. Finding types show as
    inline editor diagnostics: gutter markers, a diagnostics bar with Prev/Next (F8 / Shift+F8),
    Issue, Suppress and Open review (Ctrl+Shift+R rescans the Review tab); the pre-commit scan
    confirms before committing new review errors; the Review tab has severity/status/text
    filters, paging, history/insight summaries, select-all bulk actions (create issues, suppress,
    copy Markdown), and commit/PR/issue views annotate per-file new/fixed findings.
  - **Media player** - a custom player for audio, video and images from the vault. The library
    filters by All / Audio / Video / Images and can play, append or shuffle the visible files into
    a queue (per-file `+`, reorder, remove, clear, save as playlist). Transport: Prev / Play-Pause
    / Next / Stop, seek bar with time, loop off / all / one, A-B loop, shuffle, speed
    0.25x-2x, mute, volume up to **300%** through a Web Audio gain node, fullscreen and
    picture-in-picture for video. Images get zoom, rotate, fit / actual size and a slideshow with
    a 1-10 s interval. A set maker creates, edits, plays and deletes playlists (audio + video),
    image sets and video sets. Preferences and sets persist in `localStorage`; the queue is kept
    while switching tabs, playback pauses when you leave the tab, and closing revokes object URLs
    and clears the queue. Playlists import from JSON `xzvac-media-sets` files or M3U/M3U8
    (entries match library paths or file names); **Export** writes all sets as JSON, and
    **Export M3U** writes the current queue as a `.m3u` playlist.
  - **Summariser (v3)** - 100% deterministic and AI-free (no model, no inference, no network). It
    compares any checkpoint with the saved files or the unsaved Notepad buffer, shows symbol-aware
    change tables, possible issues (markers, debug statements, loose equality, secrets, bracket
    balance, duplicate blocks, missing tests, ...) and a rule-built Conventional Commit suggestion,
    and saves checkpoints. The v3 engine builds a source model per changed file, a workspace
    import/dependency graph with layers, cycles, frameworks, entry points and symbol references,
    per-file intent/behaviour/API-contract/blast-radius inferences, and workspace signals (risk
    grade, breaking changes, missing tests/docs, dangling imports, review focus, test plan,
    reading order). Commit generation adds a real conventional header/body/footer, alternatives,
    confidence reasons, PR title/body, branch name, changelog and release note; the context pack
    adds related files, call chains, checkpoint-history matches and a repo map within the chosen
    token budget. **Prompt Builder** opens the Context Prompt Builder drawer: a split view
    of changed files and a highlighted diff (unified, side-by-side or focused word-diff mode;
    word-level spans, collapsed unchanged runs, hunk and file navigation, optional exclusions)
    plus an editable Markdown prompt that can be copied or downloaded as `.md`. The drawer
    exports a unified `.patch` for the changed files and a standalone script-free HTML review
    report; prompts over the part limit are split into numbered parts ("Part 1 of 3") with
    Prev/Next part navigation. Presets (review, commit, PR, refactor, tests, data flow, explain,
    security, performance, changelog, custom saved presets) and token budgets (4k / 8k / 32k /
    128k / unlimited) shape the prompt; secret-like values are redacted by default and need an
    explicit click to show or copy. `summary --json` and `summary --markdown` emit
    machine-readable reports, and `summary ... --out <file>` saves the report under `/home/user`.
    **Apply patch** pastes a chat reply's unified diff, previews it in the same diff viewer,
    saves a checkpoint first and applies everything or nothing.
    Checkpoints can be saved for all files or a chosen file/folder (**partial checkpoint**,
    which records its scope so comparisons stay inside it). Each checkpoint row has a
    **Restore** button and a restore-target box: blank restores the whole checkpoint (or its
    partial scope), or a file/folder path restores only that path (removing files added in
    the restored scope and reusing unchanged blobs). Every hunk in the saved-file diff has
    **Revert hunk**, which writes the old side of that hunk into the live file (or the
    unsaved IDE buffer when that is the target); **Undo revert** restores the previous
    file/buffer text.
  - **Hex Analyser** (milestones 1-9) - opens any file in a virtualised hex grid
    without loading the whole file. Open with `hex <file> [offset]` (decimal, `0x` hex, or a
    suffix such as `64K`/`2M`), `launch newtab hex analyser`, the `+` menu, or **Open in Hex
    Analyser** in the IDE file tree. The toolbar shows file name, size, SHA-256 computed in a
    background worker, bytes per row (8/16/32, grouped in 8s), cursor offset and selection.
    **Open** lists files already in XZvac; **From PC** and drag-and-drop open a computer file
    in place while uploads are on (`fileupload true`) without importing it. The grid renders
    only visible rows plus four overscan rows, reuses row elements and keeps a 32 MB LRU cache
    of 64 KB pages; a fixed-height scrollbar proxy maps proportionally so a 500 MB file opens
    directly and its last byte is reachable. Click/drag or Shift+click to select; Shift+arrows
    extends; Esc clears; Ctrl+C copies. Copy as Hex, Plain, C array, Python bytes, Base64 or
    Text; selections over 1 MB download as a file instead of using the clipboard. The right
    **Inspector** shows endian-switched u8/i8 through u64/i64, f16/f32/f64, bits, Unix
    32/64, Windows FILETIME, DOS date/time, UTF-8/UTF-16 previews, IPv4, MAC and ULEB128/
    SLEB128 at the cursor; clicking a value copies it, missing types show `—`, implausible
    dates show the raw number. Its **Transform preview** chains/reorders XOR (byte or
    repeating key), add/subtract, NOT, bit rotate, nibble swap, 16/32-bit byte swap, ROT13,
    ROT47 and Base64 decode over the first 64 KB of a selection without changing the file,
    plus a clearly labelled single-byte XOR guess finder. The Inspector is resizable and
    collapsible (`I`), and a high-contrast byte-colour toggle is available. **Search**
    (Ctrl+F/F3/Shift+F3) runs in the worker with progress and Cancel for Hex bytes/masked
    bytes/nibble wildcards (`48 8B ?? ??`, `4? ?F`), Text (ASCII/UTF-8/UTF-16 LE/BE with
    optional A-Z case folding) and Numbers (u16/u32/u64 LE/BE). Chunks overlap by the pattern
    length so boundary matches are found exactly once; results cap at 10,000 with a clear
    note and appear as bright ticks on the minimap. The right-edge **minimap** canvas covers
    the whole file with a visible-region box and Entropy mean / Entropy max / Byte class
    modes; click or drag it to jump. A dedicated lazy worker scans 4096-byte windows
    progressively (mean and max per row, six byte-class totals), and hover shows the exact
    bits/byte with an honest label (compressed **or** encrypted above 7.2; entropy cannot
    tell which) or the dominant byte class and percentage. **Strings** (toolbar button,
    drawer, or `D`) scans ASCII, UTF-8 and UTF-16 LE/BE runs in the worker with adjustable
    minimum length (default 4), progress and Cancel; columns are offset, address, length,
    encoding, category and text, long runs are capped at 4096 characters and marked `[cut]`,
    and results cap at 100,000 with a note. Category filters (URLs and IPs, paths, config
    keys, crypto and certificates, boot logs, version strings, possible secrets, other),
    encoding/text filters and a JavaScript regex filter run through a disposable regex
    worker with a 3-second limit. Possible secrets are masked until clicked to reveal;
    clicking a row jumps and selects the string. Export text or CSV (formula-leading cells
    are prefixed with `'`). **Findings** (toolbar button or the drawer's Findings tab)
    scans the file in the hex worker for Tier 1 structures: U-Boot uImage (header CRC32
    with the CRC field zeroed, data CRC32, declared size), SquashFS 4.0 (version 4.0,
    block log/size, known compressor, declared size; older and big-endian magics are
    reported by name as low confidence "version not parsed"), ELF 32/64 (class, data
    encoding, table offsets), PE (`PE\0\0` at `e_lfanew`, sane section count), gzip
    (reserved flag bits zero), XZ (header CRC32), ZIP (plausible name length; entries are
    grouped into one archive finding via the end record), PEM (matching END line,
    classified as certificate, public or private key) and Device Tree Blob (total size
    and offsets inside the file). Alignment can be any, 4, 16, 256 or 4096 (flash);
    results cap at 10,000 with a clear note; Cancel keeps partial results. Each finding
    has offset, end, size, type, confidence, details and named fields; low-confidence
    matches are hidden until **Low confidence** is ticked; sort, filter and search work
    locally and nested findings are indented under their container. Clicking a row jumps
    to the finding, selects its header and shades named fields, and hovering a shaded
    byte shows the field name (for example `data size`). Actions: Copy details, Carve,
    Export JSON, Export CSV. Carve downloads the exact bytes; when the length is unknown
    (ELF, PE, gzip, XZ) it asks for an end offset and suggests the next finding's offset;
    header-derived names are sanitised (control characters and path separators stripped,
    never a folder). The minimap also has a **Findings** mode with coloured blocks per
    structure and hover details. The bottom drawer and Inspector are resizable;
    width/height, endian, contrast and map-mode preferences persist locally. Keyboard
    navigation also has Ctrl+Home/End, Alt+Left/Right jump history, Tab column switching
    and Ctrl+G/Go to expressions (`0x400`, `64K`, `2M`, `+32`, `-16`, `end`, `end-512`).
    **Editing** starts read-only: click the toolbar **Read-only** badge (or Edit mode in
    Tools) to switch on deliberately. A piece table provides overwrite, insert, delete and
    fill-selection with unlimited in-memory undo/redo (Ctrl+Z/Ctrl+Y); edited bytes are
    highlighted in the grid and a length change is always visible. Insert/delete in a
    firmware-looking image warns first because later offsets shift. Saving builds a new
    Blob from original slices and changed pieces without copying the whole file: **Save as**
    writes a new file in XZvac (original untouched), **Save over** asks first and replaces
    the open file only if the write succeeds; Ctrl+S saves, a failed save keeps the edits,
    and closing with unsaved edits asks first. Patches export/import as JSON `{offset, old,
    new}` hunks (`xzvac-hex-patch`); applying verifies the old bytes first and changes
    nothing on a mismatch. The Inspector gains edit mode with clickable bit buttons and
    u8/i8/u16/i16/u32/i32 writes with range checks, and search adds Replace (same length by
    default with a preview; length change is opt-in). **Tools** holds the address,
    bookmark, template and session panels. ELF program headers (falling back to allocated
    sections) or PE image base + sections give an address map; unmapped bytes show an em
    dash, `@0x...` in Go to resolves addresses, an optional address column appears in the
    grid, Strings and Findings, and labelled base presets (STM32 flash `0x08000000`, etc.)
    or a manual base override the header map. A raw Cortex-M vector table is offered as a
    suggestion with reasons and never applied automatically. **Bookmarks** (Ctrl+B or the
    Findings bookmark button) store a named range, note and colour, with jump/delete.
    **Templates** are strict JSON applied at any offset with grid annotations and a
    field/value table. Version 1 fields are `{name, type, length?}` with fixed integer,
    float, bytes and string types. Version 2 still rejects expressions/code but adds
    `count` on any field, nested `struct` fields (bounded depth/expansion), `bitfield`
    with named bit widths, `pointer` with optional `base` and resolved target offsets,
    string encodings (`ascii`, `utf-8`, `utf-16le`, `utf-16be`), `enum` labels on
    integers/bitfields, and `when` conditions (`equals`, `min`, `max`) on previously
    declared fields. Both versions round-trip through the canonical template JSON and
    session files. **Sessions** are ordinary XZvac JSON files (`*.hexsession.json`)
    holding bookmarks, notes, base address, architecture, templates and findings plus the
    file's SHA-256 and size, never file bytes or strings; loading checks the open file and
    shows a mismatch warning while still restoring the annotations. **Analyze** (Tools ->
    Analyze) adds a selection byte histogram and 256x256 byte-pair (digraph) plot, a
    pointer finder for 4- or 8-byte LE/BE values resolving into mapped segments (width
    selector, aligned-or-any stride; click a hit to jump to its target), **Find string
    refs** scans strings in the first 8 MB and lists 4/8-byte pointers that reference
    their mapped addresses, a checksum finder (CRC-32, Adler-32, FNV-1a, CRC-16 and sums)
    with optional target-byte matching, gzip-region decompression into a new XZvac file
    with a size limit, a read-only SquashFS 4 listing, a split view of two offsets, and an
    editable strict-JSON custom signature file (`/home/user/hex-signatures.json`,
    `xzvac-hex-signatures` v1 or v2) shared with Findings and `scan`. v2 accepts magic
    wildcards (`??`, nibble `?`), a byte `mask` ANDed into the magic, `alignment`
    (1-4096), `additional` patterns, `values` (u8/u16/u32/u64 LE/BE), `strings` in
    ASCII/UTF-8/UTF-16, and `checksum` validation (crc32, adler32, fnv1a32, sum8,
    sum16le, sum16be) with bounded header/body reads; v1 files keep their old strict
    schema. Saving normalizes to v2. **Disassembly** (Tools ->
    Disasm, or the Disasm bar button) loads a local vendored copy of Capstone
    (Capstone.js 5.0.9, BSD-3-Clause, no CDN) in its own lazy worker only on first use.
    The architecture and mode are shown at all times and pre-selected from ELF, PE or
    uImage headers, with manual override: ARM, Thumb, AArch64, MIPS32/64 little and big
    endian, RISC-V 32/64, x86, x86-64 and PowerPC 32/64 big-endian. Disassemble uses the
    selection or about 4 KB from the cursor and extends as you scroll; columns are offset,
    address, bytes, mnemonic and operands. Undecodable bytes become `.byte` rows aligned to
    the instruction width and decoding resumes after them; a warning appears when many
    bytes fail to decode. ELF `.symtab`/`.dynsym` and PE COFF symbol names label matching
    addresses; direct branch/call targets are clickable to follow, Alt+Left or Back
    returns, and direct call targets inside the listing get guessed labels such as
    `sub_00400090 (guess)`. **Export text** and **Export JSON** (`xzvac-hex-disasm` v1)
    download the loaded listing with labels. **Analyze functions** decodes up to 16 KB
    from the selection/cursor and builds a function list, basic-block CFG, call graph
    (callers/callees), and call/jump/data/string cross-references; the side panel jumps
    between blocks and xrefs. Labels, comments, manually defined functions and imported
    symbols (`{address: name}` or exported annotations JSON) are validated and persisted
    in `localStorage` per file name+size; **Export annotations** writes JSON and IDA or
    Ghidra Python scripts applying the labels/comments. **Binary Diff** (Tools -> Diff, or the Diff bar
    button) compares the open file A with another XZvac file or a PC file B in two modes.
    **Same offsets** compares bytes at equal offsets for equal-size patched images;
    **Aligned** finds content-defined chunk anchors with a rolling hash and runs Myers diff
    on each gap, with a size, edit-distance and time limit per gap (a gap over a limit is
    reported as one `replaced` change). The summary reports changes and bytes changed,
    added and removed; a change list with Prev/Next shows which Findings each change falls
    inside; a minimap of differences can be clicked to jump; side-by-side hex rows scroll
    together; the diff exports as JSON (`xzvac-hex-diff` v1), text or a standalone
    script-free HTML report with byte previews; **Export patch** writes an `xzvac-hex-patch` v1
    JSON file and **Apply patch** verifies the old bytes before saving a patched copy; and
    **Compare instructions** disassembles
    a selectable range (A offset, B offset, 1-256 KB; decimal, `0x` hex or K/M suffix) or
    auto-starts at 0 / PE `.text`, detecting the architecture from each file header, and
    shows an instruction-level diff (same/changed/added/removed; 3,000 instructions and
    2,000 rows shown per side).
    **Info** (Tools -> Info) is a structured binary inspector producing a report and JSON
    export for ELF (32/64, headers, segments, sections, symbols, imports/exports,
    relocations, notes), PE/PE+ (sections, directories, imports/exports, resources, TLS,
    relocations, Rich header, overlay, optional CLR header and .NET metadata: BSJB root,
    streams, module/MVID, assembly identity, types with methods, assembly references,
    resources, managed entry point), Mach-O (including fat headers), WebAssembly, Java
    class, Android DEX, Flattened Device Tree, MBR/GPT partitions and Intel HEX /
    Motorola S-record. Heuristics add packer/toolchain markers (UPX, ASPack, VMProtect,
    .NET/BSJB, Go/Rust, MSVC, GCC/Clang, PyInstaller, AutoIt, Electron), packer-like
    section names and high-entropy section warnings; every row/region with an offset
    jumps in the grid.
    **Containers** (Tools -> Containers) lists archives and firmware without mounting or
    executing anything: ZIP (shared ZIP reader), TAR and TAR.GZ, gzip/xz/bzip2/zstd/LZ4
    streams, SquashFS 4 listings with bounded regular-file extraction (full blocks and
    fragments), CramFS file extraction, UBI/UBIFS/JFFS2 bounded recovery slices,
    U-Boot uImage, Android boot images, FDT, MBR/GPT partitions and Intel HEX/S-record
    segments. Entries can be filtered and extracts are saved as a new XZvac file with a
    chosen max size (1-128 MB default 16 MB) and sanitized name; **Extract all** recovers
    every extractable entry into a fresh `recovered-<name>` folder (1000 files / 128 MB
    limit), and **String refs** scans a raw extracted entry for printable strings and
    pointer references. Unsupported extraction paths fail with a clear message.
    **Case** (Tools -> Case) is a workspace stored as ordinary JSON (`*.hexcase.json`,
    `xzvac-hex-case` v1). It keeps a case name/notes/history and up to 200 files with
    size/SHA-256, notes, findings, bookmarks, templates, disassembly annotations, IOCs
    (URLs, IPs, hashes, e-mails) and evidence entries (hash, info, scan, strings, containers).
    **Add current file** gathers the live context; **Analyze all files** scans every case
    file, dedupes findings and merges extracted IOCs. Allowlisted recipes (strict JSON list
    of `hash`, `info`, `scan`, `strings` with minLength/max, `containers`, `report`; no
    expressions/code) run on the open file, all case files or a folder with progress and
    Cancel, and can be saved to / imported from `/home/user/hex-recipes.json`. Cases
    save/load/import, can be password-encrypted (`xzvac-hex-case-encrypted` v1, PBKDF2 +
    AES-GCM) and export Markdown, recipe JSON/HTML or standalone script-free HTML reports
    with escaped content.
    **Tier 2 formats** are detected by the same streaming scanner: JFFS2 nodes (header
    CRC), CramFS (both byte orders), UBI erase-counter and volume-ID headers, UBIFS
    nodes, Zstandard frames, LZ4 frames, bzip2 streams, LZMA-alone streams (weak magic
    checked against properties byte, dictionary size and size field; always low
    confidence), TRX firmware (CRC32), Android boot images, ESP32 and ESP8266 images
    (segments walked and XOR checksum verified), PNG, JPEG, PDF, SQLite databases, DER
    certificates and tar entries. Low-confidence results stay hidden until Low
    confidence is ticked. **Terminal commands** share the same `src/hex/` logic:
    `hexdump <file> [offset] [length]` (default 256 bytes, capped at 64 KB with a note),
    `strings <file> [-n 4]`, `scan [--all] [--json] <file>` (lists Tier 1/Tier 2 and
    custom signature findings; low-confidence hidden unless `--all`; `--json` prints
    `{file,size,scanned,truncated,hiddenLow,findings}`), `entropy <file>` (small text
    graph with bits/byte and honest label) and `carve <file> <offset> <length> <out>`
    (copies an exact range into a new XZvac file, refuses past-the-end or source
    overwrite, uses `-y` to replace another existing file, shares the VFS quota checks).
    Heavy terminal commands show throttled progress and honour Cancel on files ≥1 MB.
  - **Reverse-engineering Toolkit tab** - a dedicated top-level **Toolkit** tab (opened with
    `launch newtab toolkit`, the `+` menu, or `launch newtab tools` / `re toolkit`) gives the
    reverse-engineering pages their own workspace without opening the Hex Analyser first. It has
    its own **Open** picker (XZvac files), **From PC** in-place open while uploads are on, file
    size, offset bar (decimal, `0x` hex, `K`/`M` suffixes, `end-16`) with ELF/PE address display,
    **Open in Hex** at the current offset, and eight lazy pages: **Info** (ELF, PE/.NET including
    CLR metadata, .NET class/method tree and IL disassembly, PE resources and certificate
    summaries, Mach-O, WASM and Dalvik bytecode disassembly, Java class, DEX, FDT, MBR/GPT,
    Intel HEX/S-record with hints and JSON export), **Containers** (ZIP, TAR/TAR.GZ, compressed
    streams, SquashFS list/extract, CramFS extract, UBI/UBIFS/JFFS2 recovery entries, uImage,
    Android boot, FDT, partitions, HEX/S-record with bounded extraction, Extract all and String
    refs), **Templates** (strict JSON v1/v2 layouts with nested structs, bitfields, pointers,
    enums, encodings and conditionals), **Map** (entropy heat strip with stored region overlays
    and a clickable region list), **Analyze** (histogram/digraph, 4/8-byte pointers, string
    references, checksum finder, gzip, SquashFS, split view and custom signatures v1/v2),
    **Disasm** (function discovery, CFG and SVG control-flow graph, pseudocode/IR, recursive
    disassembly, grouped/filterable xrefs, labels/comments/annotations, IDA/Ghidra export),
    **Diff** (aligned/same-offset byte diff, reports, binary patch export/apply with old-byte
    verification, and selectable-range instruction diff) and **Case** (case files, recipes,
    evidence, IOC analysis, encryption, Markdown/JSON/HTML reports). The same pages remain
    available inside the Hex Analyser Tools panel when working directly with a hex grid.
  - **Command palette, shortcuts and workspace bundles** - `Ctrl+Shift+P` opens a searchable
    command palette (tabs, all Toolkit pages, commands and XZvac files); `Alt+1`..`Alt+6` switch
    tabs and `Alt+Shift+1`..`Alt+Shift+8` open Toolkit pages directly. `settings export [file]`
    saves one `xzvac-workspace-settings` JSON bundle with settings, aliases, disabled commands,
    keybindings and the saved recipe library; `settings import [file]` validates and restores
    it.
  - **Saved builds and `change version`** - the previous releases are saved as builds **v1.0.2**
    (git tag `v1.0.2`, commit `75518bd`), **v1.0.6**, **v1.0.8**, **v1.0.15** and **v1.0.16**, and
    this release is saved as build **v1.1.0**; `builds` lists the saved builds and the active one.
    `change version vx.x.x` switches the active build to one of the saved builds (for example
    `change version v1.0.2`, `change version v1.0.6`, `change version v1.0.8`,
    `change version v1.0.15`, `change version v1.0.16` or `change version v1.1.0`); an
    unknown/unsaved version is refused with the saved list. The active build identity is used by
    `version`, `env`, `sysinfo`, `check`, `bios` and the boot banner, and persists across reloads;
    the bundled code is always the v1.1.0 app, so switching to an older saved build reports that
    saved build identity only.
  - The same tools can be opened from the command line with
    `launch newtab notepad`, `launch newtab media player`, `launch newtab summariser`,
    `launch newtab hex analyser` or `launch newtab toolkit`; `hex <file> [offset]` opens the Hex
    Analyser on a file.
- **Independent verify worker, BIOS and recovery box:** `verify` runs in a small separate worker
  (`verify.worker`) that checks that the browser features work, that every file in the service
  worker's precache list is fetched (cache or network, including a check of the resources the page
  loaded), and that all filesystem data is intact (IndexedDB index, OPFS blobs and sizes,
  checkpoints, journal checksums, recorded SHA-256 hashes). `verify --deep` additionally
  hashes every referenced live and checkpoint blob byte-for-byte, validates checkpoint
  entry shape/sizes, and reports mismatches with `fsck --repair` guidance; `check` runs the
  classic browser checks in that worker, and the BIOS runs there too. The tab bar shows an
  **Offline: fresh/stale/missing** badge from the verify worker's precache reader. Typing
  `bios` opens a **full-screen BIOS**
  (it covers the whole viewport, tab strip included) straight away - no POST gate. Tabs: Main,
  Adv, Boot (splash, prompt style, theme, sound, font size, background self-check), **Alias**
  (create, edit and delete your own command aliases, which the prompt expands at the command
  position; existing commands are reserved; I/E import or export a JSON list of aliases
  and disabled commands), **Cmds** (turn commands on or off; disabled
  commands refuse to run, `bios` itself cannot be disabled; `/` filters commands by name,
  alias, group or summary), **Data** (storage summary, request
  persistence, backup, fsck, and a **Wipe ALL filesystem data** action that deletes every file,
  checkpoint, setting, alias and disabled-command entry after typing WIPE, then reloads with a
  fresh slate), Diag (the POST checks) and Exit. A single background self-check runs 4.5 s after
  the prompt (setting `verify.auto`) and stays silent unless something is broken.
  When XZvac reports an error (fatal start, core-worker failure, an unexpected error, a failed
  self-check) a centred recovery box appears that accepts exactly one command, `launch help`,
  which runs the self-check and shows recovery steps. The normal command prompt refuses
  `launch help` - it is not a command there.
- **Font:** every piece of text in XZvac - terminal, tabs, menus, buttons, editors, dialogs and
  splash - uses the IBM VGA 8x16 face. There is no other UI font; `font` only changes the text
  size.
- **Files:** `dir`, `cd`, `copy`, `move`, `md`, `del`, `trash`/`undelete`, `type`, `more`,
  `findstr`, `hex`, `search`, `tree`, `size`, `space`, `info`, `stat`.
- **Editing:** `nano` (in-terminal, alternate screen, grapheme-aware, undo/redo ranges, drafts),
  `notepad` (the classic overlay editor with multiple document tabs), `start` previews, and `start guide` (or `open guide`)
  to read the full in-app user guide in the pager. The guide covers every command, the IDE,
  media player, Summariser, Prompt Builder, BIOS, Hex Analyser, shortcuts, limits and
  troubleshooting; the main guide and detailed Hex section load on demand in their own lazy
  chunks and work offline.
- **Media commands:** `probe`, `thumbnail`, `convert` (WebP/JPEG/PNG), `rotate`, `ascii`,
  `optimize` (`--dry-run`, `-y`, and optional idle reclaim with `optimize.auto on`).
- **Checkpoints and words:** `summary` (workspace, one file, or two checkpoints), `commit`
  (rule-built message), `log --commits`, `prompt` (`--out`, `--copy`, `--preset`, `--tokens`,
  `--base`, `--context`), `apply <reply.txt>`, `diff`, `check`, `bios`, `verify`, `fsck`,
  `backup`, `restore`, `download`.
- **Network and safety:** `ping` times same-origin HTTPS requests and says it is not ICMP;
  uploads are off in every tab until `fileupload true`; `share` refuses HTML/SVG; `eval` only
  after `debug on`, in a disposable worker with its own CSP.
- **Speed tools:** `bench` (write sweep, read, image, cat, tree, memory, boot, diff engine) and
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
npm test           # 437 Vitest unit tests in 40 files (parser, calc, diff engine + v3 analysis + review scanner, IDE + builds + virtual tree, hex sources/offset/view/tab helpers/search/inspect/transforms/copy-as/entropy/strings/Tier 1 + Tier 2 signatures/scanner/carving/piece table/patch/addresses/templates (v1/v2)/bookmarks/session, binary format parsers + .NET metadata/IL + PE resources/certificates + WASM/DEX disassembly + containers/case workspace + encryption/recipes/IOCs, disassembly detection/engine/native-Capstone/analysis fixtures + CFG/pseudocode/recursive disasm, binary diff same-offset/aligned/instruction-range/view/exports + diff patches, parser fuzz limits, prompt parts/review report, terminal formatters, languages, zip/ZIP64, SHA-256, CRC32, journal/recovery, names, nano buffer, launch parsing, verify formatting, user guide, helpers)
npm run e2e        # 88 Playwright tests in 24 specs in real Chrome against a fresh build + preview (about 14 minutes)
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
| `assets/index-*.js` (main entry) | 128.7 KB | 130 KB |
| `assets/core.worker-*.js` | 39.4 KB (+ shared small chunks) | 40 KB |
| lazy `assets/cmd-*.js` chunks | largest 15.0 KB (`cmd-ide-core`) | 15 KB each |
| `assets/cmd-workspace-*.js` (tab strip + lazy tool loading) | 3.8 KB | 15 KB |
| `assets/cmd-media-tab-*.js` (custom Media player, lazy) | 12.3 KB (+ 1.6 KB CSS) | 15 KB |
| `assets/cmd-prompt-drawer-*.js` (Context Prompt Builder, lazy) | 11.3 KB | 15 KB |
| `assets/cmd-prompt-core-*.js` (lazy; shares the engine chunk below) | 8.4 KB | 15 KB |
| `assets/cmd-tabs-core-*.js` (tab helpers in core) | 3.4 KB | 15 KB |
| `assets/cmd-hex-*.js` (Hex Analyser command) | 0.5 KB | 15 KB |
| `assets/cmd-hex-tab-*.js` (Hex Analyser tab: grid, selection, search UI, findings wiring, tools host) | 14.3 KB (+ 4.1 KB CSS) | 15 KB (guard added) |
| `assets/xz-hex-tools-*.js` (lazy Tools panel: editing/save/patch/replace, addresses, bookmarks, templates, sessions, Disasm and Diff tabs) | 16.8 KB | not a `cmd-*` chunk (lazy on first use) |
| `assets/xz-hex-analyze-*.js` (lazy Analyze page: histogram, digraph, pointer/checksum, string refs, gzip, SquashFS, split view, custom signatures) | 7.0 KB | not a `cmd-*` chunk (lazy on first use) |
| `assets/xz-hex-info-*.js` / `xz-hex-containers-*.js` / `xz-hex-case-*.js` (lazy Info, Containers and Case pages) | 2.2 / 4.0 / 8.5 KB | 15 / 15 / 20 KB (guards added) |
| `assets/xz-toolkit-*.js` (dedicated Toolkit tab shell + standalone Templates and Map pages) | 8.5 KB | 15 KB (guard added) |
| `assets/xz-hex-formats-*.js` (shared ELF/PE/Mach-O/.NET/WASM/Java/DEX/FDT/MBR/GPT/HEX/SREC parsers) | 23.5 KB | 25 KB (guard added) |
| `assets/cmd-il-*.js` / `cmd-wasm-disasm-*.js` / `cmd-dex-disasm-*.js` (lazy IL/WASM/Dalvik decoders) | 2.3 / 1.4 / 2.0 KB | 15 KB (generic cmd-*) |
| `assets/cmd-settings-bundle-*.js` (lazy settings/workspace export-import and recipes) | 2.5 KB | 15 KB (generic cmd-*) |
| `assets/xz-hex-containers-core-*.js` (shared container listing/extraction core) | 8.2 KB | 20 KB (guard added) |
| `assets/xz-hex-custom-sig-*.js` (shared v1/v2 custom signature compiler, one per build graph) | 4.4 KB each | 10 KB (guard added) |
| `assets/cmd-disasm-*.js` (lazy Disassembly UI chunk) | 13.3 KB | 15 KB (generic cmd-*) |
| `assets/cmd-diff-*.js` (lazy Binary Diff UI chunk) | 11.9 KB | 15 KB (generic cmd-*) |
| `assets/cmd-containers-*.js` (shared container helper chunk) | 8.6 KB | 15 KB (generic cmd-*) |
| `assets/cmd-intelhex-*.js` / `cmd-squashfs-*.js` (shared HEX/SREC and SquashFS helpers) | 5.0 / 3.4 KB | 15 KB (generic cmd-*) |
| `assets/cmd-carve-*.js` (lazy carve helpers + `carve` command) | 0.4 / 1.0 KB | 15 KB (generic cmd-*) |
| `assets/cmd-hexdump-*.js` (lazy `hexdump` command) | 0.7 KB | 15 KB (generic cmd-*) |
| `assets/cmd-strings-*.js` (lazy `strings` command + shared string formatter) | 0.6 / 2.3 KB | 15 KB (generic cmd-*) |
| `assets/cmd-scan-*.js` (lazy `scan` command with `--json`/progress/cancel) | 1.1 KB | 15 KB (generic cmd-*) |
| `assets/cmd-entropy-*.js` (lazy `entropy` command) | 0.5 KB | 15 KB (generic cmd-*) |
| `assets/cmd-minimap-*.js` (lazy entropy/byte-class/findings minimap) | 2.6 KB | 15 KB (guard added) |
| `assets/cmd-inspector-*.js` (lazy Inspector + edit mode + transform preview + XOR finder) | 6.8 KB | 15 KB (guard added) |
| `assets/cmd-drawer-*.js` (lazy Findings + Strings drawer, filters, export, addresses, bookmark action) | 7.1 KB | 15 KB (guard added) |
| `assets/cmd-copyas-*.js` (lazy copy-as encoders/export Blob) | 1.0 KB | 15 KB (generic cmd-*) |
| `assets/cmd-hex-guide-*.js` (lazy detailed Hex Analyser guide section) | 6.4 KB | 15 KB (guard added) |
| `assets/hex.worker-*.js` (Hex SHA-256, search, entropy map, strings and scanner worker; parser code is in the shared signatures chunk) | 8.4 KB | 15 KB (guard added) |
| `assets/xz-signatures-*.js` (Tier 1 + Tier 2 signature validators and streaming scanner, shared by the hex worker and `scan`; custom schema compiler split into `xz-hex-custom-sig`) | 13.5-13.6 KB each | 15 KB (guard added) |
| `assets/disasm.worker-*.js` (Disassembly worker; lazy-loads the vendored Capstone chunk and WASM) | 3.5 KB | 15 KB (guard added) |
| `assets/diff.worker-*.js` (same-offset and aligned binary diff worker) | 3.5 KB | 15 KB (guard added) |
| `assets/xz-capstone-*.js` + `assets/capstone-*.wasm` (vendored Capstone.js 5.0.9, lazy on first disassembly; precached for offline) | 83.3 KB gz JS + 3.2 MB WASM (976.3 KB gz) | vendored third-party, not a `cmd-*` budget |
| `assets/cmd-guide-*.js` (main in-app user guide) | 14.9 KB | 15 KB |
| `assets/cmd-ide-core-*.js` (GitHub-style IDE backend: repos, review scanner, batches, undo, commits, issues, PRs, checks) | 15.0 KB | 15 KB |
| `assets/xz-engine-*.js` (deterministic Summariser v3 engine + review scanner, lazy on first `summary`/`prompt`/`commit`/`review`) | 69.6 KB | not a `cmd-*` chunk (shared by prompt/summary/commit/review) |
| `assets/xz-shiki-*.js` / `xz-notepad-*.js` (+ 4.3 KB CSS) | 41.5 / 37.9 KB | lazy IDE only |
| `assets/xz-lang-*.js` (one lazy chunk per grammar, fetched on demand) | e.g. python 4.2 KB, typescript 16.3 KB | not precached |
| `assets/verify.worker-*.js` (independent verify worker + full-screen BIOS) | 19.9 KB | 20 KB (guard added here) |
| `index.html` (inline CSS, splash markup; IDE markup lives in the lazy chunk) | 5.9 KB | 8 KB |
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

Additional measurements from the Hex Analyser add-all pass on this machine (AMD Ryzen 7 8745HS,
32 GB RAM, Windows, headless Chrome 159, 2027-01-01): opening a 1 GB in-memory File in the Hex
grid showed first rows in **275.6 ms** (target <300 ms; 500 MB was 129.1 ms), jump to 512 MB
in **19.9 ms** (target <100 ms), and scrolling 150 frames had **0 long tasks**; measured rAF
callback work was p50 **4.9 ms**, p95 **10.8 ms**, max **16.4 ms** (the headless compositor's
frame interval was ~21 ms p50, so host refresh cadence—not JS work—limited wall-clock frame
time). Whole-origin `measureUserAgentSpecificMemory` was **11.0 MiB idle**, **15.2 MiB with the
empty Hex tab open**, and **20.8 MiB after opening the 1 GB file** (+9.8 MiB over idle, target
<150 MB). A synthetic 2 GB Blob was accepted and displayed as 2.0 GB, but this Chrome build
could not read slices back from that synthetic File (the grid showed placeholders and the
minimap reported an unreadable file), so the 2 GB read path and jump-to-end were not verified.
The pre-change startup/idle memory baseline was not captured separately; the idle figure above
is the current build only. These are single-run numbers, not averages.

## Honest limits

- **Summariser v2 scope (no model):** the local summary model, its worker, the `model` command,
  the `summary.model` setting and the Hugging Face CSP entries are removed; the engine makes no
  network request and the CSP is `connect-src 'self'`. Structure and symbol detection is
  heuristic (masked source, brace/indent ranges, line-based rules), not a parser. Patch replies
  must be unified diffs touching text files under `C:\home\user`; file renames and binary
  patches are refused, and a patch applies only when every hunk matches exactly. Token counts are
  estimates (`length / 4`). Old cached model weights are offered for deletion once on idle
  (`model.cleanupAsked`). The section 4 budgets were measured with `bench diff` on the build
  machine (see DECISIONS.md); the target N250 laptop was not available here.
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
  (including `bench diff`), backup/restore/download, `eval` and its worker CSP, `check`,
  `bios --quick`, `ping`, offline boot through the service worker, the tab strip spacing and
  `launch newtab`, the IDE tab, the custom Media player (queue, transport, speed, loop,
  shuffle, A-B loop, volume/mute, image zoom/rotate/fit and slideshow) with its playlist /
  image-set / video-set maker and persistence, the Summariser tab and drawer (buffer diff,
  redaction and explicit unredacting, edits kept across option changes, regenerate, views,
  wrap, hunk navigation, copy, apply patch preview and confirm), `summary` (workspace, file,
  two checkpoints), `commit` (rule message, edit), `prompt --out` / `--copy`, `apply`
  (good, bad and path-escaping replies), the 3,000-line +2 -2 case and hostile file content,
  `verify` (works, fetched files, filesystem data, plus detecting a deleted blob and reporting
  it as a failure), the full-screen BIOS (coverage of the tab strip, Boot settings saved with
  F10 and surviving a reload, creating and using an alias, disabling/enabling a command, wiping
  everything into a fresh slate, `bios --quick`), the recovery box (only `launch help` accepted,
  run against a simulated error and a fatal missing-API start, `launch help` refused in the
  normal prompt) and the silent background self-check. `share` clipboard links, `update`
  (waiting service worker), old-model cache cleanup (no old cache exists in a fresh profile),
  fullscreen / picture-in-picture in the player, and the drawer's virtualised diff path (diffs
  over 2,500 rows) were not run end to end. The Hex Analyser tests cover the virtualised grid,
  go-to, keyboard navigation, picker, in-place PC opening, empty/one-byte files, a synthetic
  500 MB drop (first rows, last byte and a 256 MB jump), selection/copy-as, the Inspector
  values/endian/click-copy, transform chaining/reordering, the XOR guess list, Hex/Text/Number
  search with a 2 MB chunk-boundary match, F3/Shift+F3, invalid patterns and the >1 MB
  download path, plus a 100 MB worker search timing and long-task check (now also measuring
  the 100 MB entropy map), the minimap's mean/max/byte-class hover values and click/drag
  seeking, and the Strings drawer (encodings, categories, secret mask/reveal, row jump,
  category/text/regex filters, invalid/catastrophic regex timeout, TXT/CSV downloads with
  formula protection, adjustable minimum length and D toggle), and the Findings scanner
  (uImage/SquashFS/DTB/PEM/ELF fixtures plus a low-confidence gzip, low-confidence hiding,
  filter/sort, alignment rescan, row jump + header shading, `data size` field hover, Copy
  details, byte-exact carve, unknown-length carve prompt, JSON/CSV export and Findings
  minimap blocks/hover), plus editing (read-only guard, deliberate edit mode, grid typing,
  undo/redo, overwrite/insert/delete with firmware-length warning, highlight and length
  change), patch verification/export, Inspector bit/value writes and range checks, search
  replace preview/apply, Save as/Save over hash checks, unsaved-close guard and
  deleted-in-XZvac status, addresses (ELF map, address column, `@address` go-to, gap em
  dash, presets, manual override), Cortex-M suggestion, Strings/Findings addresses,
  bookmarks, strict templates and session save/load/mismatch warning, disassembly (ELF
  architecture pre-selection, columns, call-target guess labels, branch follow + Alt+Left
  and Back, missing-header manual choice, wrong-architecture `.byte` rows and warning,
  scroll extension), and binary diff (aligned one inserted byte as one change plus one
  changed byte, Findings overlap, synced panes, minimap, Prev/Next, JSON/text exports and
  same-offset mode), plus the five terminal commands (`hexdump` default/offset errors,
  `strings` and `-n`, `scan` Tier 1+2 and `--all` low-confidence behaviour, `entropy`
  labels, `carve` exact hash/refusals/`-y` overwrite). Tier 2 parsers are covered by
  valid, truncated, corrupted, noise-with-magic and 10,000-input fuzz tests each,
  using synthetic fixtures from `scripts/gen-hex-fixtures.mjs`. The offline test also
  runs disassembly with the network off. (The GitHub Pages deployment itself runs
  through the workflow and is smoke-checked at the live URL.)

## Layout

```text
index.html            CSP, VGA-only CSS, tab strip, splash (skull + ANSI Shadow logo), tool tabs, overlays
public/               service worker, eval worker, skull art, icons, manifest, font
src/main.ts           xterm, line editor, splash timing, MainApi implementation, lazy workspace loader
src/ui/workspace.ts   tab strip + IDE, Summariser and Hex tool loading; lazy-loads the media tab, command palette (command-palette.ts) and Ctrl+Shift+P / Alt+digit shortcuts
src/ui/media-tab.ts   custom Media player, queue and set maker (own lazy chunk + media-player.css)
src/ui/hex/           Hex Analyser tab (hex-tab.ts), virtualised grid + field annotations (grid.ts), lazy minimap (minimap.ts), lazy Inspector/transforms (inspector.ts), lazy Findings/Strings drawer (drawer.ts), lazy Tools panel (tools.ts + tools-types.ts), lazy Analyze (analyze.ts), Disasm (disasm.ts) and Diff (diff.ts) tabs and hex.css
src/ui/toolkit/       Dedicated Toolkit tab (toolkit-tab.ts), standalone Templates (templates.ts) and Map (map.ts) pages and toolkit.css; hosts Info, Containers, Map, Analyze, Disasm, Diff and Case pages with its own file picker and offset bar
src/ui/tool.ts        ToolController interface shared by the tab controllers
src/ui/editor-overlay.ts  classic Notepad overlay with multi-document tabs
src/hex/              hex pure logic: byte sources/page cache, offsets, view maths, copy-as, decode, transforms, search, entropy map, strings scan/categories/export, piece-table editing, patch export/apply + binary diff patches, address maps + Cortex-M suggestion, strict structure templates, bookmarks, session files, analysis (histogram/digraph/pointers/checksums), bounded gzip decompression, read-only SquashFS listing, CramFS/ZIP/TAR container listing/extraction, case file/IOCs/saved recipes and PBKDF2+AES-GCM case encryption, disasm detection/engine/symbols/instdiff/export/recursive/CFG helpers, binary diff logic + diff view/export (JSON/text/HTML), terminal formatters
src/hex/formats/      structured parsers (ELF, PE + resources/certificates, .NET metadata/tree, IL/WASM/Dalvik decoders loaded on demand, Mach-O, WASM, Java, DEX, FDT, MBR/GPT, HEX/SREC)
src/hex/disasm/vendor/  vendored Capstone.js 5.0.9 (ES module glue, WASM, BSD-3-Clause licence and NOTICE)
src/hex/signatures/   Tier 1 validators (uImage, SquashFS, ELF, PE, gzip, XZ, ZIP, PEM, DTB), tier2/ Tier 2 validators (JFFS2, CramFS, UBI/UBIFS, Zstandard, LZ4, bzip2, LZMA alone, TRX, Android boot, ESP32/ESP8266, PNG, JPEG, PDF, SQLite, DER certificates, tar), editable custom signature file, streaming scanner, findings export and safe carve names
tests/fixtures/hex/   generated synthetic Tier 2 fixtures (see scripts/gen-hex-fixtures.mjs; no real vendor firmware)
src/workers/hex.worker.ts  background SHA-256, search, entropy-map, strings and Tier 1 signature scanner worker for the Hex Analyser
src/workers/disasm.worker.ts  disassembly worker; lazy-loads the vendored Capstone chunk and WASM on first decode
src/workers/diff.worker.ts  same-offset and aligned binary diff worker
src/workers/regex.worker.ts  disposable regex worker (also filters string texts with a UI timeout)
src/commands/hex.ts, hex-guide.ts  lazy hex command + lazy detailed Hex Analyser guide section
src/ui/recovery.ts    recovery box (only `launch help`), lazy-loaded with its own styles
src/ui/prompt-drawer.ts + .css, prompt-diff-view.ts  Context Prompt Builder drawer (lazy chunk)
src/ui/bios-screen.ts + .css  full-screen BIOS overlay (80x25 coloured frames, key forwarding)
src/workers/verify.worker.ts  independent verify worker: checks, fetched files, storage scan, BIOS
src/boot/verify-client.ts      lazy main-thread client for the verify worker (timeouts + restart)
src/shell/verify-format.ts     verify/BIOS result shapes and plain-text formatting
src/shell/prompt-core.ts       worker-side prompt data, prompt build, reply preview/apply, tab summary
src/bios/             canvas, full-screen setup (aliases, commands, wipe), checks, quick POST, flow
src/engine/           deterministic engine: normalize, myers, patience, diff, hunks, intraline,
                      moved, mask, symbols, classify, issues, secrets, highlight, assemble, patch, report
src/shell/            parser, registry, executor (aliases + disabled commands), core worker, protocol, perf, importer, io pool, tabs-core
src/vfs/              journal, recovery, OPFS/IndexedDB storage, quota, tree, text cache, names
src/commands/         beginner, media, summariser v2 (summary, commit, prompt, apply, bench diff) and the rest; advanced/ has advanced commands (including hexdump, strings, scan, entropy, carve)
src/workers/          io, image, regex, verify, hex, disasm, diff and shared xz-signatures chunks
src/media/            sniffing, probing, image pool, playlist JSON/M3U import/export
src/lib/              zip/ZIP64, SHA-256, CRC32, change detection helpers, calc, pool, histogram, levenshtein
src/boot/, src/bios/  splash, capability checks, service worker, lock, idle governor, checks/setup/canvas
src/terminal/, src/ui/ xterm setup, writer, line editor, nano buffer, preview, notepad overlay, upload gate
scripts/              precache injection, size budget, icon generator, gen-hex-fixtures.mjs
tests/unit/, tests/e2e/ Vitest and Playwright suites; tests/fixtures/ generated hex fixtures
docs/                 DECISIONS.md, COMMANDS.md
```
