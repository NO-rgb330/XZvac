/**
 * XZvac user guide. Kept in its own lazy chunk so the full text never bloats
 * the core worker; `start guide` fetches it and shows it in the pager.
 */

const GUIDE = String.raw`
==============================================================================
                           XZvac USER GUIDE
                Everything in the terminal operating system
==============================================================================

HOW TO READ THIS GUIDE
  This is the full-screen pager (also used by 'more', long 'type'/'tree' output
  and the BIOS log): Space/f/PgDn next page; b/PgUp back; Down/Enter and Up
  move a line; Home/g first, End/G last; /word then Enter searches, n finds
  the next match; q, Q or Esc closes.
  Open this guide any time with:  start guide   (or: open guide)
  Command help:  help   help --all   help <command>   ( ? is an alias )
  Stored in the app, fetched on demand, and works offline.

==============================================================================
1. WHAT XZVAC IS
==============================================================================
  XZvac is a cmd.exe-styled terminal operating system running entirely inside
  Google Chrome. There is no server account and nothing you type is sent
  anywhere. Your files, folders, trash, checkpoints, settings, aliases, logs
  and saved state live in this browser profile using OPFS (Origin Private
  File System) for blobs and IndexedDB for metadata, checkpoints and settings.
  After the first visit a service worker caches the app, so it boots and
  works offline. It needs a real web origin (https:// or http://localhost);
  opening index.html from disk will not work. Network requests are only
  same-origin app asset fetches (and the optional 'ping' timing the app host).
  The AI-free tools are deterministic: the Summariser, Prompt Builder, review
  scanner and change rules use local code only. No model, inference service
  or third-party API is involved. Files are not encrypted at rest; anyone
  using this Chrome profile could open them. Keep backups with 'backup'.

==============================================================================
2. FIRST STEPS AND THE TERMINAL
==============================================================================
  When XZvac starts you see the skull splash and the XZvac logo for about
  five seconds, then the prompt. The prompt starts in C:\home\user and looks
  like a cmd.exe prompt:  C:\home\user>  You can switch to a Unix-style
  prompt with 'settings prompt unix' or in the BIOS Boot tab.
  Type a command and press Enter. Commands are not case sensitive. Names
  with spaces must be quoted: copy "my notes.txt" backup. A # at the start
  of a word begins a comment; ^ escapes the next character. There are no
  pipes, redirection, globs (*), variables or && command chains. Use one
  command per line, or write a script file and run it with 'replay'.
  Flags use cmd-style single dashes or long double dashes: dir -a,
  search --type f --size >1M. A flag that takes a value accepts --name=value
  or --name value. Quoted arguments are always literal, and -- ends flags.

  LINE EDITING AND HISTORY
    Left / Right .................... move the cursor
    Ctrl+Left / Ctrl+Right .......... move by word (Alt works too)
    Home / Ctrl+A ................... start of line
    End / Ctrl+E .................... end of line
    Backspace / Delete .............. delete before / at the cursor
    Ctrl+W .......................... delete the previous word
    Ctrl+U .......................... delete to the start of the line
    Ctrl+K .......................... delete to the end of the line
    Up / Down ....................... recall older / newer command
    Tab / Shift+Tab ................. complete command or path
    Esc ............................. clear the current line
    Ctrl+C .......................... cancel the line or stop a running command
    Ctrl+L .......................... clear the screen and repaint the prompt
    Ctrl+V .......................... paste from the clipboard
    Enter ........................... run the command
  Pasting several lines joins them into one command after showing a notice.
  Ctrl+Shift+C / Ctrl+Shift+V copy and paste terminal text. Right-click
  copies selected text, or pastes when nothing is selected.
  The last 1000 commands are saved in history. 'history' shows them;
  'history 20' shows the last 20; 'history -c' clears it; typing !12 runs
  history entry 12 again. The command prompt tab cannot be closed.
  Esc cancels prompts and closes previews. F6 moves focus to the terminal.
  The window title changes with 'title <text>'. 'cls' or 'clear' clears the
  screen without touching files. 'echo <text>' prints text; 'date' prints
  the local date and time; 'calc 12*7+3' evaluates + - * / % ** and
  parentheses. 'tour' is a five-step opt-in guided lesson.

==============================================================================
3. PATHS, FOLDERS AND STORAGE
==============================================================================
  The filesystem uses Windows-style display paths and accepts both \ and /.
  C:\home\user (also written /home/user) is your home folder. 'cd' alone
  goes home; 'cd ..' goes up; 'cd name' enters a folder; 'pwd' prints the
  current folder. Absolute paths start at the root drive C:\. Locked system
  areas C:\system and C:\bin hold logs and internals and refuse writes or
  deletes. C:\lost+found is used by recovery. Folders whose names start
  with a dot are hidden unless you use 'dir -a'.
  The disk is copy-on-write: copying or editing files creates new blobs only
  when bytes change; checkpoints keep old blobs alive. The displayed disk has
  a 20 GB XZvac cap, further limited by Chrome's site quota and a 50 MB
  reserve. 'space' shows quota, cap, effective size, used bytes with a bar,
  trash, checkpoints, free bytes and persistence. Chrome may allow less and
  can evict non-persistent data under disk pressure: use 'space' and 'backup'.
  Writes are journaled; after an interrupted session XZvac recovers files
  and reports how many. 'mount' lists storage backends; 'fsck' checks blob
  and index integrity.

==============================================================================
4. FILES AND FOLDERS: EVERY FILE COMMAND
==============================================================================
  dir [folder]        List a folder (alias: ls). -a shows hidden dot-files;
                      -1 names only; -r recurses; -l adds a type column;
                      --sort name|size|date. Folders show <DIR>; the footer
                      counts files, bytes and free space. Very large listings
                      stop at 500 rows.
  cd [folder]         Change folder; no argument goes to C:\home\user.
  pwd                 Print the current folder.
  md <name>           Make a folder (alias: mkdir); missing parents are
                      created. Quote names with spaces.
  new <file>          Make an empty file (alias: touch); never erases.
  copy <src> <dst>    Copy file/folder (alias: cp). An existing folder dst
                      copies inside; otherwise dst is the new name. -r copies
                      a folder; -y overwrites without asking. Copies share
                      bytes until changed. No wildcards.
  move <src> <dst>    Move/rename (alias: mv); destination parent must exist;
                      -y overwrites; the prompt follows a moved folder; cannot
                      move a folder into itself.
  ren <old> <new>     Rename in place; no slashes in the new name.
  del <name>...       Permanently delete files (alias: rm); folders need -r.
                      Directory deletes ask unless -y or -q. No undo: use
                      trash. System folders, home and the root are protected.
  trash [name]        Move to recoverable trash, or with no name list trash
                      contents (original folder, age, size). 'trash empty'
                      empties after confirmation; -y skips it. Trash lives at
                      C:\system\trash and is locked.
  undelete <name>     Restore from trash to the original folder (or home if
                      it is gone); collisions get a free name. --purge empties
                      the trash; -y skips confirmation.
  type <file>         Print text (alias: cat); -n 20 shows the first 20 lines.
                      Binary files are refused with a hint. Long output uses
                      the pager; bounded slices, 5000-line print limit.
  more <file>         Page a text file (alias: less) with the guide's pager
                      keys. Alternate screen and lazy line index: huge files
                      are never fully loaded.
  start <file>        Preview (alias: open). Text is sanitized and limited to
                      the first 1 MiB (a note says when truncated). Images,
                      audio and video use the overlay with a local blob URL.
                      HTML/SVG are shown safely and never execute. 'start
                      guide' opens this guide. Esc closes. Unsupported binary
                      types suggest export/download.
  download <name>     Save to Downloads (alias: export). Folders zip as
                      <folder>.zip; 'download <name> at <folder>' picks from
                      another folder; 'download backup full' zips everything.
                      Chrome starts the download; XZvac cannot confirm when it
                      ends. Lazy-loaded.
  findstr <text> <file>...
                      Search text (alias: grep). Case-insensitive; -s is
                      sensitive; -i forces insensitive; -E uses a regex in a
                      disposable worker with a 3 s timeout; -v inverts; -r
                      searches folders. Prints line numbers, up to 1000
                      matches; skips binary files.
  search <text>       Find files/folders by name below the current folder
                      (alias: find). Also --name <text>, --type f|d,
                      --size >10M / <1M / =500K, --mtime -7 (last 7 days) or
                      +30 (older than 30 days). Caps at 200 plus a count.
  recent [count]      Latest modified user files (10 default) with date, size
                      and full path.
  info <file>         Name, type, size, media dimensions, modified date, path,
                      probe details and warnings; works on folders. --json.
  size [folder]       Folder total size (alias: du) and five biggest entries.
  tree [folder]       Draw the folder tree. -L 2 limits depth; --all-text
                      prints huge trees instead of the pager; --out file.txt
                      saves; --files includes files in counts (default). Trees
                      over 500000 lines require --out.
  stat <path>         Every inode field, including internal ids and blob id.
  hash <file>         SHA-256 computed on demand.
  link <file> <new>   Second name sharing the same bytes (copy-on-write, not
                      an OS hard link).
  dupes [folder]      Find duplicates by size, head and full hash.
  fsck [--repair]     Check integrity (alias: chkdsk); --repair fixes what it
                      safely can; --json available.

  TEXT UTILITIES (advanced, lazy-loaded)
    head [-n 20] <file>   First lines.
    tail [-n 20] <file>   Last lines; -f follows until Ctrl+C.
    wc <file>             Count lines, words and bytes.
    sort [-r] [-n] [-u] <file>   Sort lines; reverse, numeric, unique.
    uniq [-c] <file>      Drop adjacent duplicates; -c counts them.
    diff [-u] <a> <b>     Unified diff of two text files (5 MB each).
    apply <reply.txt>     Apply a unified diff: preview, save a checkpoint,
                          then apply all or nothing. Extracts fenced diff
                          blocks. Every hunk must match exactly. Text files
                          under C:\home\user only; binary patches and renames
                          refused; reply max 2 MB.

==============================================================================
5. EDITING: NOTEPAD OVERLAY, NANO AND THE PLUS MENU
==============================================================================
  notepad [file]      Open the classic overlay text editor (alias: edit).
                      Ctrl+S saves; Esc closes. Files over 2 MB open
                      read-only with a clear notice. The overlay is separate
                      from the full IDE tab.
  nano <file>         Edit inside the terminal on an alternate screen.
                      Grapheme-aware buffer, undo/redo ranges and crash
                      drafts. Keys: Ctrl+O save, Ctrl+X exit, Ctrl+G help,
                      Ctrl+F find, Ctrl+K cut line, Ctrl+U paste, Ctrl+_
                      go to line, Alt+U undo, Alt+E redo, Ctrl+C shows the
                      cursor position. Files over 5 MB open read-only and
                      over 16 MB are refused. Saving keeps line endings and
                      encoding choices; binary files are refused.
  The '+' button in the tab bar opens IDE, Media player, Summariser or Hex
  Analyser in a new tab. The equivalent terminal commands are:
    launch newtab ide
    launch newtab media player
    launch newtab summariser
    launch newtab hex analyser
  Accepted aliases include notepad/editor, media/player, summary/summarizer
  and hex/hexanalyser. 'launch help' is refused at the normal prompt; it
  exists only in the recovery box. Switching tabs keeps the prompt running.

==============================================================================
6. THE IDE TAB: A LOCAL GITHUB-STYLE WORKSPACE
==============================================================================
  Open via 'launch newtab ide' or '+'. The IDE tab has a repository sidebar
  left, tab row top, sections below.
  REPOSITORIES: up to 1000. 'home' maps to C:\home\user (protected); others
  live at C:\home\user\repos\<name>. New Repository asks name, description
  and optional README. Header/sidebar: repository search, saved builds,
  star/favourite, branch selector, New branch, Add file, Add folder, Upload,
  Duplicate repository, Delete repository. All local: no server, no
  public/private setting. Terminal folders under repos are adopted too.
  CODE: home shows the README (rendered Markdown) and About (files, branches,
  commits, size, top languages). The virtualised file tree has nested
  folders, New file, New folder, Rename, Delete, Refresh, a file filter
  (Ctrl+P focuses, Esc clears) and a clickable breadcrumb.
  Selection/operations: click opens text files; clicking a binary or
  non-text file still selects it (the editor explains why it cannot open)
  so Delete, Copy, Move and Rename work. Ctrl/Cmd+click toggles multi-select,
  Shift+click selects a range, Ctrl+A selects all visible, Esc clears.
  Delete confirms then deletes; F2 renames the single selection; Ctrl+C /
  Ctrl+V copy/paste; Ctrl+Z undo; Ctrl+Y or Ctrl+Shift+Z redo; Del and the
  toolbar buttons match. Drag a selected row/group onto a folder or root to
  move. Pasting an existing name creates a unique "copy" name. Copy/paste
  works across repositories and whole folders recursively; moves/copies are
  batched into single VFS applies. Deletes are soft (hidden undo area);
  Undo/Redo keeps up to 30 operations per repository. Upload uses the browser
  picker and respects the upload gate.
  EDITOR: syntax highlighting for 75 languages from extension, filename or
  content sample. Shiki, Oniguruma WASM and grammar chunks lazy-load and
  grammars are cached at runtime. Up to 2 MB uses a native textarea overlay;
  larger files (up to 64 MB) use a virtualised line editor that tokenises
  only the visible window, with scaled sizer, horizontal chunking for long
  lines, selection/caret overlays, undo/redo, clipboard, word/line/page
  movement, Tab/Shift+Tab indent, find, replace and go-to-line.
  Save with Ctrl+S or the Save button; the footer shows language, cursor,
  encoding and line endings. Ctrl+F find, Ctrl+H replace, Ctrl+G go-to-line.
  Preview toggles rendered Markdown or a safe first-lines preview, updating
  live for small files. Name field, encoding/EOL controls, Save and Close
  complete the editor. Unsaved changes are guarded on file/repo switch or close.
  COMMITS AND BRANCHES: saving writes to the working tree. Type a message and
  press Commit changes to record it on the current branch; a pre-commit
  review scan asks for confirmation when new review errors appear. Commits
  lists history with per-file added/removed stats and archived before/after
  diff previews; details show a review brief (risk, counts, fixed/new
  findings, linked issue evidence). New branch creates; the branch selector
  switches; merges happen through pull requests.
  ISSUES: open/closed filters, labels, comments, create, close, reopen.
  Issues created from a review finding keep the finding origin and show Fix
  evidence (open, verified, likely, unverified, regressed) built from linked
  commits ("Fix ... (#1)", "Closes #1"), removed findings, changed regression
  tests and passing Checks runs; a closed issue with concrete proof but no
  test/check shows "strong".
  PULL REQUESTS: create from a branch head to a base, view changed files and
  stats, comment, merge, close, reopen. The merge gate blocks merging on new
  or worsened error findings or regressed linked issues; details include a
  review brief with risk, new/fixed findings and linked issue evidence.
  ACTIONS: local Checks workflow (README check, conflict markers, secrets,
  TODO markers, large files, files scanned); no external CI.
  RELEASES: create tags with release notes and a target commit.
  REVIEW AND INSIGHTS: deterministic offline rule scanner over the working
  tree, a selected file, a branch vs main, the latest commit or latest PR.
  Findings show rule ID, severity, confidence, path:line, redacted evidence
  and a suggestion. Rules: secrets, eval/dynamic code, shell/SQL injection,
  unsafe HTML, weak crypto, insecure HTTP, merge markers, invalid JSON,
  unbalanced brackets, swallowed errors, loose equality, leftover debug
  output, loose type escapes, TODO markers, long functions, deep nesting,
  duplicate blocks, large files; semantic-lite: broken relative imports,
  unawaited promises, unguarded null/undefined lookups, unreachable code,
  missing returns, unclosed resources, await in loops. Cross-file insights
  report line stats, added/removed API exports, files importing changed
  modules, routes, environment variables and manifest/lockfile notes.
  Commit-range comparison uses from..to. Line-independent fingerprints show
  new, fixed, still present, improved or worsened findings plus deterministic
  risk. History/trends persist in ide.state.v1. Findings open at their line,
  can be suppressed with a reason (shown under Suppressed, restorable with
  Unsuppress) or turned into an issue. The Review tab has severity/status/
  text filters, paging, history/insight summaries and select-all bulk actions
  (create issues, suppress, copy Markdown). Inline editor review shows gutter
  markers and a diagnostics bar with Prev/Next (F8 / Shift+F8), Issue,
  Suppress and Open review. Ctrl+Shift+R rescans while in Review.

==============================================================================
7. THE MEDIA PLAYER TAB
==============================================================================
  Open with 'launch newtab media player' or the '+' menu. It plays audio,
  video and images from the vault using blob URLs; Chrome's own codecs
  apply (MP4/WebM/OGG audio and video, WAV, MP3, images and so on).
  Unsupported codecs show a clear message.
  LIBRARY (left): filter All / Audio / Video / Images. Play list replaces
  the queue with the visible files and plays; Add list appends them;
  Shuffle shuffles them into the queue and plays. Each file row has a '+'
  to append it. Refresh library rescans the vault.
  TRANSPORT AND CONTROLS: Prev, Play/Pause, Next, Stop, seek bar with
  elapsed/total time. Loop cycles off / all / one. Shuffle toggles
  automatic next shuffle. A-B loop: Set A, Set B, A-B clear (media only).
  Speed cycles 0.25x, 0.5x, 0.75x, 1x, 1.25x, 1.5x, 2x. Mute toggles and
  volume goes 0-300% through a Web Audio gain node. Fullscreen works for
  audio/video/image stages; Picture-in-picture is offered for video.
  Images add zoom out/in, Fit on/off (or actual size) and rotate left/right,
  plus a slideshow interval cycling 1-10 seconds (default 3 s).
  KEYBOARD (when focus is not in an input/textarea/select): Space play or
  pause; Left/Right previous or next; Up/Down volume +/-5%; M mute;
  L loop; S shuffle; F fullscreen. Space on a focused button activates the
  button instead. Escape closes the set maker.
  QUEUE (right): reorder with its up/down controls, remove items, clear
  queue, or Save as playlist. The queue survives switching tabs; playback
  pauses when you leave the tab. Closing the tab stops playback, revokes
  object URLs and clears the queue.
  SETS: New set opens the maker for Playlist (audio+video), Image set or
  Video set. Choose a kind, name, tick files, create or edit. Saved sets
  can be played, edited and deleted. Preferences (volume, loop, shuffle,
  speed, slideshow interval, mute, fit) and sets persist in localStorage.

==============================================================================
8. THE SUMMARISER TAB AND DETERMINISTIC ENGINE
==============================================================================
  Open with 'launch newtab summariser' or the '+' menu. It is 100% AI-free:
  no model, no inference, no network. It compares a checkpoint with the
  saved files or with the unsaved Notepad editor buffer, and lets you save
  checkpoints. You can pick the base checkpoint in the tab, refresh, type a
  checkpoint message and save. A Summariser run shows symbol-aware change
  tables, possible issues (TODO/FIXME markers, debug leftovers, loose
  equality, secrets, bracket balance, duplicate blocks, missing tests),
  and a rule-built Conventional Commit suggestion.
  The v3 engine builds a source model per changed file and a workspace
  import/dependency graph with layers, cycles, frameworks, entry points and
  symbol references. It produces per-file intent, behaviour, API contract
  and blast-radius inferences, plus workspace signals: risk score/grade,
  breaking changes, missing tests or docs, dangling imports, review focus,
  test plan and reading order. Commit generation adds a real conventional
  header, body and footer, alternatives, confidence reasons, a PR title and
  body, branch name, changelog and release note. The context pack adds
  related files, call chains, checkpoint-history matches and a repo map
  within the chosen token budget.
  TERMINAL COMMANDS
    summary             Whole workspace vs the last checkpoint: changed
                        files table, line counts, symbols, possible issues,
                        change analysis, risk, review focus, dependency and
                        migration notes, test plan, open questions,
                        architecture notes, and suggested commit message.
    summary <file>      One file vs the last checkpoint, with its unified
                        diff, symbol changes, issues and change notes.
    summary <a> <b>     Compare two checkpoints by their hex ids (4+ chars,
                        as printed by commit/log).
    commit              Suggest a rule-built message from the diff; accept
                        or type your own. commit -m "message" saves
                        directly. commit -y accepts the suggestion. Up to
                        the last 50 checkpoints are kept.
    log --commits       Show checkpoint history in the system log.
  HISTORY/INSIGHTS: the engine is heuristic, not a compiler parser; token
  counts are estimates (length / 4). Review scan results compare before and
  after findings and risk.

==============================================================================
9. PROMPT BUILDER AND APPLY PATCH
==============================================================================
  prompt [file] [--copy] [--preset review] [--tokens 8k] [--out file]
         [--base <checkpoint-id>] [--context 1|3|5|10|full] [--no-redact]
  'prompt' opens the Context Prompt Builder drawer, or with --out writes a
  Markdown prompt into a file under C:\home\user, or with --copy copies it
  to the clipboard. With neither flag it opens the drawer; it works offline
  and sends nothing anywhere. --base compares against a checkpoint;
  --context sets diff context lines; secret-like values are redacted by
  default and --no-redact includes them.
  THE DRAWER: split view of changed files, a highlighted diff with
  word-level spans, collapsed unchanged runs, hunk and file navigation and
  optional file exclusions, and an editable Markdown prompt. Toggle views
  split / diff / prompt. Presets: review, commit, pr, refactor, tests,
  dataflow, explain, security, perf, changelog, custom (custom presets are
  saved). Token budgets: 4k, 8k, 32k, 128k, unlimited. Code-changing presets
  ask the AI for a unified diff that Apply patch can use. Secret-like
  values stay hidden until you explicitly click to show or copy them.
  Copy or download the prompt as .md. Settings remember preset, tokens,
  context, view and optimize preferences.
  APPLY PATCH: use the drawer's Apply patch or save a reply to a file and
  run 'apply reply.txt'. It previews added/removed counts and per-file
  status, saves a checkpoint first, then applies everything or nothing.
  Only text files under C:\home\user are accepted; binary patches and
  renames are refused; every hunk must match exactly.

==============================================================================
10. CHECKPOINTS, BACKUP, RESTORE, IMPORT AND SHARE
==============================================================================
  CHECKPOINTS: 'commit' saves a workspace snapshot (last 50 kept).
  'summary' compares with the last one; 'prompt --base <id>' with another;
  'log --commits' lists them. Snapshots share unchanged blobs with live
  files and are not encrypted; they live in this browser profile.
  BACKUP: 'backup' (lazy) builds a zip of your files plus a manifest and
  downloads it to your computer. 'download backup full' does the same via
  the download command. 'backup' includes only your own files, never system
  folders such as C:\system. Do it regularly: clearing site data, deleting a
  profile or disk pressure can remove local files.
  RESTORE: 'restore' (lazy) loads an XZvac backup zip chosen from your
  computer and asks before changing anything. It needs uploads enabled
  ('fileupload true'); '--in-place' and -y are accepted flags. It restores
  user files, not system folders.
  IMPORT: 'import [folder]' opens the file picker and copies chosen files
  into the current folder or the named existing folder. 'import --folder'
  brings in a whole folder tree. Both need uploads enabled. The upload
  gate starts off in every new tab; 'fileupload true' turns it on for that
  tab and shows the [uploads on] badge, 'fileupload false' turns it off.
  It also gates restore.
  SHARE: 'share <file>' copies a temporary local blob link to the clipboard.
  The link only works in this browser while this tab stays open. Sharing is
  refused for HTML and SVG files for safety.

==============================================================================
11. SYSTEM, VERIFY, BIOS, SETTINGS AND SAVED BUILDS
==============================================================================
  System inspection: info, stat, hash, fsck, mount, env, which, sysinfo, net,
  ping, log. 'sysinfo' is a one-screen summary of version, browser, renderer,
  isolation, cores, WebGPU, service worker, stored files, quota, checkpoints,
  startup times and memory. 'env' shows HOME, USER, PWD and version. 'which
  <cmd>' says built-in (core worker) or lazy-loaded. 'net' shows online state
  and connection hints. 'ping [-c 4] [-w seconds]' times same-origin HTTPS
  requests to the XZvac host (not ICMP). 'log [--tail 50] [--level warn]
  [--commits]' shows the on-device system log. 'jobs' (tasklist) lists running
  jobs; 'kill <id>' (taskkill) stops one.
  perf / memory / trace  'perf' shows measured performance (or "not measured
  yet"); 'memory' reports browser memory use (idle target under 70 MB where
  measurable); 'trace <command...>' prints per-phase timings for one command.
  'bench' measures real disk, image, cat, tree, memory, boot and diff-engine
  speed; see 'help bench' for subcommands.
  check / syscheck    Browser capability checks in the independent verify
                      worker (classic POST checks), shown PASS/WARN/FAIL.
                      --json prints JSON; --out file saves a copy; also writes
                      C:\system\logs\syscheck.json. WARN is usually fine.
                      Setting verify.auto runs a silent background self-check
                      about 4.5 s after the prompt unless something breaks.
  verify              Same independent worker: checks browser features, every
                      file in the service worker precache list (cache or
                      network, including page-loaded resources) and all
                      filesystem data: IndexedDB index, OPFS blobs/sizes,
                      checkpoints, journal checksums and recorded SHA-256
                      hashes. Reports problems, never repairs. --json; --out
                      copies; latest report at C:\system\logs\verify.json.
                      Use 'fsck --repair' for repairs. Non-zero exit on failure.
  bios [--quick] [--theme gray|blue]
                      Full-screen BIOS setup immediately (covers the whole
                      viewport including tab strip). --quick prints only the
                      POST checks; --theme picks gray or blue. Runs in the
                      verify worker. Tabs: Main and Adv are read-only
                      browser/isolation, renderer, worker-pool and machine
                      details. Boot edits splash on/off, prompt style, theme,
                      sound, font size and verify.auto; F9 loads defaults;
                      F10 saves Boot settings and exits; Esc exits and asks
                      when settings changed. Alias creates, edits and deletes
                      command aliases (expanded only at the command position;
                      existing command names reserved; N new, D/Delete
                      remove). Cmds turns commands on/off (disabled commands
                      refuse to run; 'bios' cannot be disabled). Data shows
                      storage, request persistence, backup, fsck and Wipe ALL
                      filesystem data (type WIPE; deletes files, checkpoints,
                      settings, aliases and disabled-command entries, then
                      reloads fresh). Diag runs POST checks live. Exit offers
                      save, discard or defaults when Boot settings are pending.
                      A fatal start, worker failure, unexpected error or
                      failed self-check shows the recovery box; it accepts
                      exactly one command, 'launch help', which self-checks
                      and prints recovery steps (normal prompt refuses it).
  settings            List all settings with values and choices: theme (cmd,
                      light, amber, green), font.size (8-40), prompt (cmd,
                      unix), splash (on, off), sound (on, off), verify.auto
                      (on, off), prompt.preset, prompt.tokens, prompt.context,
                      prompt.view, optimize.auto (off, ask, on). 'settings key
                      value' changes; 'settings key' shows its value. Theme
                      applies to terminal and tabs; prompt changes the prompt.
  theme [name]        Show themes or switch: cmd (black/grey, default), light
                      (black on white), amber (amber on dark brown), green
                      (green on black). Clears any 'color' override.
  font +2 / font -1   Change text size (IBM VGA 8x16 only; range 8-40).
                      'font' alone prints the current size.
  color [0a]          cmd-style colour override: two hex digits, background
                      then foreground (e.g. 0a = black on light green).
                      'color' alone resets colours to the current theme;
                      'theme' also clears overrides.
  title <text>        Change the browser window title.
  beep                Short PC-speaker tone when sound is on; else silent.
  matrix              Falling character rain; any key stops it.
  skull               Show the splash skull art again.
  reset               Permanently deletes all XZvac data. Requires typing
                      ERASE; -y does not bypass it. Run 'backup' first.
  update              Restart with a waiting app version (only when a new
                      version was downloaded in the background).
  version / about / ver   Active build, bundled code, build hash/date,
                      renderer and isolation state.
  builds              List saved builds and the active one.
  change version vX.Y.Z  Switch active build identity among saved builds
                      (v1.0.2, v1.0.6, v1.0.8, v1.0.15, v1.0.16); unknown
                      versions list valid ones. Bundled code is always newest;
                      switching changes reported identity in version, env,
                      sysinfo, check, bios and the boot banner, and persists
                      across reloads. The IDE sidebar also lists saved builds.

==============================================================================
12. MEDIA COMMANDS
==============================================================================
  probe <file>        Read image and media headers without decoding: type
                      detected from content and/or name, dimensions, details
                      and warnings. --json prints JSON.
  convert <src> [dst] [--format webp|jpeg|png] [--quality 0.8] [--max-dim 1920] [-y]
                      Convert a raster image. Default output is WebP next to
                      the source; dst may be a file or folder. Quality is
                      0.01-1; max-dim at least 16. SVG and unsupported
                      formats are refused; AVIF is not offered. Existing
                      files ask before replacing unless -y.
  optimize [--dry-run] [folder] [-y]
                      Estimate (--dry-run) or perform WebP conversion of
                      images in a folder, saving space. Setting optimize.auto
                      (off, ask, on) can offer idle reclaim. Works on user
                      files only.
  thumbnail <image> [--size 256]
                      Create <name>-thumb.jpg next to the image using the
                      image worker pool. Size 16-4096 px. Refuses if it
                      already exists.
  ascii <image> [--cols N]
                      Draw a raster image as ASCII art in the terminal.
  rotate <image> <90|180|270>
                      Rotate an image in place by the given degrees.

==============================================================================
13. DEVELOPER AND SCRIPT COMMANDS
==============================================================================
  debug on|off       Turn developer mode on or off.
  eval <js>          Run JavaScript in a disposable worker. Needs debug on;
                     asks once per session; CSP blocks network; never runs
                     from replay.
  replay <script>    Run a script file, one command per line (no &&, pipes
                     or redirection; comments start with #).
  trace <command...> Print per-phase timings for one command.
  'help <command>' shows exact usage, flags and notes for any command;
  'help --all' lists every advanced and developer command.

==============================================================================
14. OFFLINE, PERSISTENCE, LIMITS AND TROUBLESHOOTING
==============================================================================
  PERSISTENCE AND PRIVACY: files live in OPFS; metadata, checkpoints,
  settings, history, aliases and IDE state live in IndexedDB/localStorage.
  Clearing Chrome site data deletes them; 'space' shows persistence (BIOS
  Data can request it). Nothing is uploaded; the CSP allows only same-origin
  connections ('self').
  LIMITS: no encryption at rest; no pipes/redirection/globs/variables/&&;
  folders need -r to copy or delete; text tools refuse binary files; file
  size caps are noted with each feature; last 50 checkpoints; 1000 repos;
  30 IDE undo ops per repo; convert is raster only (JPEG/PNG/WebP, no AVIF
  encode, no audio/video transcoding); share links only work in this tab and
  refuse HTML/SVG; eval needs debug on and has no network; Summariser/review
  rules are heuristic, offline, not compiler parsers; uploads off per tab
  until 'fileupload true'.
  TROUBLESHOOTING:
    - start cannot open a file: 'info'/'probe' shows its type; binary files
      do not preview as text; use 'download' to open on your PC.
    - Wrong folder: 'pwd' and 'dir'; C:\system and C:\bin are locked.
    - File missing in IDE: pick the right repository (others live under
      C:\home\user\repos\<name>) or confirm with 'dir'/'search'.
    - Unsaved editor changes: Ctrl+S saves; footer shows Modified vs Saved.
    - Uploads off: 'fileupload true'; badge shows [uploads on].
    - Command refused: disabled in BIOS Cmds, misspelled, or upload-blocked;
      'which <cmd>' checks existence.
    - Broken data: 'check' then 'verify'; 'fsck --repair' repairs safely.
      Back up what you can first.
    - Recovery box: accepts only 'launch help' (self-check + recovery steps).
    - New version ready: type 'update'.
    - Performance: 'perf', 'memory', 'bench', 'trace', 'sysinfo'.
    - Storage full: 'space' shows trash/checkpoints; 'trash empty' or
      'undelete --purge' frees space; 'size' finds big folders; 'optimize'
      shrinks images; download or delete large files.
  MORE HELP: 'start guide', 'help', 'help --all', 'help <command>', 'tour'.

==============================================================================
15. HEX ANALYSER TAB
==============================================================================
  Open with 'hex <file> [offset]' or 'launch newtab hex analyser', the + menu,
  or Open in Hex Analyser in the IDE file tree. It opens files read-only for
  now. Open lists files in XZvac; From PC (or dropping a file) opens a PC file
  in place while uploads are on, without importing it. The toolbar shows name,
  size and SHA-256 (background worker), bytes per row 8/16/32, cursor offset
  and selection. Click a byte or use arrows, PgUp/PgDn, Home/End;
  Ctrl+Home/Ctrl+End jumps to the first/last byte. Ctrl+G or Go to accepts
  decimal, 0x hex, 64K, 2M, +32, -16, end and end-512. The grid renders only
  visible rows plus overscan with a 32 MB/64 KB page cache, so very large
  files open quickly and the last byte is reachable.

==============================================================================
                            END OF XZVAC GUIDE
==============================================================================
`;

function wrapLine(line: string, width: number): string[] {
  if (line.length <= width) return [line];
  const indent = /^\s*/.exec(line)![0];
  const words = line.slice(indent.length).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const out: string[] = [];
  let cur = indent;
  for (const word of words) {
    if (cur.length === indent.length) cur += word;
    else if (cur.length + 1 + word.length <= width) cur += ' ' + word;
    else {
      out.push(cur);
      cur = indent + word;
    }
  }
  if (cur.length > indent.length || !out.length) out.push(cur);
  return out;
}

/** Wrap the guide to the terminal width (capped at 100 columns for readability). */
export function guideLines(cols: number): string[] {
  const width = Math.max(24, Math.min(cols, 100));
  const lines: string[] = [];
  for (const raw of GUIDE.split('\n')) {
    lines.push(...wrapLine(raw, width));
  }
  return lines;
}
