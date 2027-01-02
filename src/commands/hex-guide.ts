/**
 * Hex Analyser guide section, kept in its own lazy chunk so the detailed hex
 * help never squeezes the core `start guide` chunk (prompt section 3.4).
 */
const GUIDE = String.raw`
==============================================================================
15. HEX ANALYSER TAB
==============================================================================
  OPENING: 'hex <file> [offset]' (decimal, 0x hex, 64K, 2M), 'launch newtab
  hex analyser', the + menu, or Open in Hex Analyser in the IDE file tree.
  The reverse-engineering pages also have their own top-level Toolkit tab:
  'launch newtab toolkit', the + menu, or the Toolkit button in the tab bar.
  It has its own file picker (Open / From PC), offset bar and Open in Hex
  button, with Info, Containers, Templates, Map, Analyze, Disasm, Diff and
  Case pages (eight in all); no Hex grid is needed to use them. The Tools
  panel inside the Hex Analyser exposes the same pages alongside editing,
  address, bookmarks and sessions.
  Files open read-only; click the Read-only badge (or Edit mode in Tools) to
  edit deliberately. Open lists files in XZvac; From PC or dropping a file
  opens a PC file in place while uploads are on ('fileupload true'), without
  importing it. Toolbar: name, size, background SHA-256, bytes/row 8/16/32
  grouped in 8s, Inspector toggle, high-contrast toggle, Go to, copy-as and
  Find. Ctrl+G or Go to accepts decimal, 0x hex, 64K, 2M, +32, -16, end,
  end-512. Arrows/PgUp/PgDn/Home/End move; Ctrl+Home/Ctrl+End jump to the
  first/last byte; Alt+Left/Right walk Go to jumps; Tab switches hex/text
  column focus; I collapses the Inspector. The grid renders only visible rows
  plus overscan with a 32 MB cache of 64 KB pages, so very large files open
  quickly and the last byte is reachable.
  SELECTION AND COPY AS: click/Shift+click or drag to select; Shift+arrows
  extends; Esc clears. 'Copy as' (or Ctrl+C) copies the selection, or the
  cursor byte when nothing is selected, as Hex (DE AD BE EF), Plain
  (deadbeef), C array, Python bytes, Base64 or Text. Selections over 1 MB are
  downloaded as a file instead of using the clipboard.
  INSPECTOR: right panel (drag the divider to resize; width remembered).
  At the cursor, with Little/Big endian toggle: u8/i8, u16/i16, u24/i24,
  u32/i32, u64/i64, f16/f32/f64, bits, Unix time 32/64, Windows FILETIME,
  DOS date/time, UTF-8, UTF-16 LE/BE, IPv4, MAC, ULEB128, SLEB128. Types that
  do not fit show a dash; implausible dates show the raw number. Click a
  value to copy it. Transform preview chains steps over the first 64 KB of
  the selection: XOR with a byte or repeating text key, add/subtract, NOT,
  bit rotate, nibble swap, 16/32-bit byte swap, ROT13, ROT47, Base64 decode.
  Add, reorder with Up/Dn, remove or Clear; nothing changes the file. The
  XOR finder tries all 256 single-byte keys and ranks readable text: it is a
  guess only, never proof of the key.
  SEARCH: Ctrl+F or Find. Hex supports bytes, ?? and nibble wildcards (4? ?F)
  and masked bytes; Text supports ASCII/UTF-8/UTF-16 LE/BE with optional
  case-insensitive A-Z; Number supports u16/u32/u64 in LE or BE. Find runs in
  the worker with progress and Cancel; matches are highlighted and counted,
  F3/Shift+F3 (or Prev/Next) walk them, and bright ticks on the minimap show
  where they are. Chunks overlap by the pattern length so matches across chunk
  boundaries are found exactly once. Results stop at 10,000 matches and say
  when the limit is reached. In edit mode the find bar adds Replace: same
  length is the default, the preview shows the match count and whether length
  changes, and Length must be ticked to allow a different length. Replace
  changes one match; Replace all changes every match as one undo step.
  EDITING AND SAVING: the piece table supports overwrite, insert, delete and
  fill-selection; Ctrl+Z/Ctrl+Y undo and redo within a 64 MB undo budget.
  Edited bytes are highlighted and a length change shows '(was N)'. Insert or
  delete in a firmware-looking image asks first because later offsets shift.
  The Inspector in edit mode adds clickable bit buttons and u8/i8/u16/i16/
  u32/i32 writes with range checks. Save as (Ctrl+S) creates a new XZvac file
  and keeps the original; Save over asks first and replaces the open XZvac
  file only if the write succeeds; space is checked before writing and a
  failed save keeps the edits. Closing or opening another file with unsaved
  edits asks first. Patches export and import as JSON hunks {offset, old, new}
  (format xzvac-hex-patch, version 1); applying verifies old bytes first and
  changes nothing on a mismatch. If the open file is deleted or resized in
  XZvac, a status line says so while the loaded copy stays readable.
  TOOLS - ADDRESS, BOOKMARKS, TEMPLATES, SESSIONS, INFO, CONTAINERS, MAP,
  ANALYZE, DISASM, DIFF, CASE:
  Tools opens a panel with Edit & Save, Address, Bookmarks, Templates,
  Session, Info, Containers, Map, Analyze, Disasm, Diff and Case pages
  (Disasm and Diff buttons also appear on the bar). Address maps
  come from ELF program headers (or allocated sections), PE image base plus
  sections, or a manual base; unmapped bytes show an em dash. Go to accepts
  @0x08000400, presets are labelled common bases (STM32 flash 0x08000000,
  etc.) not detections, and the address column is an opt-in checkbox in the
  Address page. A raw Cortex-M vector table offers a base suggestion with
  reasons and is never applied until Use suggested base is clicked. Ctrl+B
  bookmarks the selection (or cursor byte) with name, note and colour; the
  Findings drawer can bookmark a finding too. Bookmarks list with Jump and
  Delete. Templates are strict JSON (no expressions or code). Version 1 fields
  are {name, type, length?}; version 2 adds count, nested struct fields with a
  fields list, bitfield with named bit widths, pointer (length 4/8, optional
  base) with resolved target offsets, enum labels, string encodings ascii /
  utf-8 / utf-16le / utf-16be, and when conditions (equals, min, max) that must
  refer to a previously declared field. Paste or load one, Validate and add,
  then Apply at an offset (or the cursor); fields are shaded in the grid and
  shown in a value table, with em dashes when a field runs past the end of the
  file. Sessions save as ordinary XZvac files
  (<file>.hexsession.json) holding bookmarks, notes, base address,
  architecture, templates and findings plus the file's SHA-256 and size, never
  file bytes or strings; the Session page lists XZvac sessions, loads one and
  warns visibly when the open file's size or hash does not match while still
  restoring the annotations.
  ANALYZE: Tools -> Analyze. Shows a byte histogram and 256x256 byte-pair
  (digraph) plot for the selection (or 4 KB from the cursor), a pointer
  finder (width 4 or 8 bytes, aligned-or-any stride) that lists LE/BE values
  resolving inside mapped segments (click a hit to jump to its target),
  Find string refs (scans strings in the first 8 MB and finds 4/8-byte
  pointers to their mapped addresses), a checksum finder (CRC-32, Adler-32,
  FNV-1a, sums, CRC-16) over a range with optional target hex matching,
  gzip decompression of the selected region into a new XZvac file with a
  size limit, a read-only SquashFS 4 listing, and a split view of two
  offsets. The editable Custom signature file (C:\home\user\hex-signatures.json,
  strict JSON format xzvac-hex-signatures version 1 or 2) adds user patterns
  to Findings Scan and the scan command; saving validates and normalizes it
  to version 2. Version 2 accepts wildcard magic (?? and nibble ?), a byte
  mask ANDed into the magic, alignment 1-4096, additional patterns, values
  (1/2/4/8 bytes), strings (ascii/utf-8/utf-16le/utf-16be) and a checksum
  (crc32, adler32, fnv1a32, sum8, sum16le, sum16be).
  DISASSEMBLY: Tools -> Disasm (or the Disasm bar button). The architecture
  and mode are shown at all times and pre-selected from ELF, PE or uImage
  headers; override the selector freely. When no header is recognised you
  must choose an architecture before Disassemble runs. Disassemble uses the
  selection, or about 4 KB from the cursor; scrolling to the bottom loads the
  next 4 KB. Columns: offset, address, bytes, mnemonic, operands. Capstone
  (Capstone.js 5.0.9, BSD-3-Clause, vendored locally, no CDN) is loaded only
  on first use inside its own worker and WASM. Undecodable bytes appear as
  .byte rows aligned to the instruction width and decoding continues after
  them; a visible warning appears when many bytes fail to decode, because
  the architecture or mode is probably wrong. Click a direct branch/call
  target to follow it; Alt+Left or the Back button returns. Confirmed ELF
  and PE symbol-table names label matching addresses; direct call targets
  inside the listing are labelled as guesses such as sub_00400090 (guess),
  not confirmed functions. Export text downloads the loaded listing with
  labels and Export JSON downloads xzvac-hex-disasm version 1. Analyze
  functions decodes up to 16 KB from the selection/cursor and shows a
  function list, basic-block CFG and an SVG control-flow graph (nodes are
  clickable), a pseudocode/IR panel, call graph and grouped incoming/outgoing
  call/jump/data/string xrefs with a filter box. Recursive follows call and
  branch targets into a bounded instruction listing. Labels, comments,
  manual function starts and imported symbol JSON persist locally per file
  name+size; annotations export as JSON or IDA/Ghidra Python scripts.
  BINARY DIFF: Tools -> Diff (or the Diff bar button). Compares the open file
  (A) with another XZvac file or a PC file (B). Same offsets is fast, byte for
  byte, and right for equal-size patched images. Aligned handles inserted and
  deleted bytes: content-defined chunk anchors found with a rolling hash are
  aligned first, then Myers diffs the gaps; each gap has a size, edit-distance
  and time limit, and a gap that hits a limit is reported as one replaced
  change. The summary reports changes and bytes changed, added and removed.
  The changed-range list shows which findings each change falls inside and
  works with Prev/Next and the diff minimap (click to jump). Side-by-side hex
  rows scroll together and changed rows are highlighted. Export the list as
  JSON (xzvac-hex-diff version 1), a text report, or a standalone script-free
  HTML report with byte previews. Compare instructions disassembles a
  selectable range (A offset, B offset, 1-256 KB; decimal, 0x hex or K/M)
  or auto-starts at 0 / PE .text, detecting the architecture from the file
  headers, and shows an instruction-level diff (unchanged, changed, added
  and removed rows). Export patch saves the diff as an xzvac-hex-patch v1
  JSON file; Apply patch checks the old bytes first, then saves the patched
  copy as a new XZvac file.
  INFO: Tools -> Info parses structured formats into a report (also exportable
  as JSON, with clickable offsets): ELF 32/64, PE/PE+ including optional CLR
  header, .NET metadata tree and IL disassembly (streams, assembly identity,
  types, methods, resources, managed entry point), PE resources/certificates,
  Mach-O/fat, WebAssembly and Dalvik code disassembly, Java class, DEX, FDT,
  MBR/GPT and Intel HEX / Motorola S-record. Symbol/export/import rows with an
  offset can jump to Disasm. Hints list toolchain/packer markers and
  high-entropy sections.
  CONTAINERS: Tools -> Containers lists ZIP, TAR/TAR.GZ, gzip/xz/bzip2/zstd/LZ4
  streams, SquashFS 4, CramFS with file extraction, UBI/UBIFS/JFFS2 recovery
  entries, U-Boot uImage, Android boot images, FDT, MBR/GPT and HEX/S-record
  segments. Read-only and never mounted or executed. Extract writes one entry
  as a new XZvac file (sanitized name, max size 1-128 MB); Extract all recovers
  every extractable entry into a fresh recovered-<name> folder (1000 files /
  128 MB limit); String refs scans an extracted raw entry for printable
  strings and pointer references.
  CASE: Tools -> Case stores a workspace as an ordinary *.hexcase.json file:
  notes, history and up to 200 files with SHA-256/size, notes, findings,
  bookmarks, templates, annotations and evidence. Recipes are strict JSON
  arrays of allowlisted ops (hash, info, scan, strings with minLength/max,
  containers, report) and never execute code. Saved recipes live in
  /home/user/hex-recipes.json (import/export supported); runs target the open
  file, all case files or a folder, show progress and can be cancelled.
  Analyze all files scans every case file, dedupes findings and extracts
  URLs, IPs, hashes and e-mail IOCs. Cases save/load/import, export Markdown,
  recipe JSON/HTML reports and standalone script-free HTML reports, and can
  be encrypted with a password (PBKDF2 + AES-GCM; xzvac-hex-case-encrypted).
  MAP: Tools -> Map draws an entropy heat strip with stored region overlays
  (partitions, sections, embedded headers) and a clickable region list.
  MINIMAP: narrow canvas beside the grid covering the whole file, with a box
  showing the visible region. 'Map' selects Entropy mean, Entropy max, Byte
  class or Findings (coloured blocks per detected structure, hover for type,
  offset and confidence); click or drag the strip to jump. A separate lazy worker scans in
  4096-byte windows progressively (mean and max per canvas row), so small
  high-entropy islands are not hidden in max mode. Hover shows the exact
  bits/byte, the honest label (below 1 padding/very repetitive, 1-5
  structured/text, 5-7.2 often machine code, above 7.2 compressed OR
  encrypted - entropy cannot tell which) or dominant byte class and
  percentage. Byte classes are zero, erased flash, printable, whitespace,
  control and high bytes; colour is never the only cue.
  STRINGS DRAWER: click Strings or press D. Scan lists ASCII, UTF-8, UTF-16 LE
  and BE runs; adjust Min length (default 4, 1-4096) then Scan; Cancel stops
  and keeps what was found. Columns: offset, address, length, encoding,
  category, text. Long runs are capped at 4096 characters and marked
  [cut]; results cap at 100,000 and say so. Filter by category (URLs and IPs,
  paths, config keys, crypto and certificates, boot logs, version strings,
  possible secrets, other), encoding, text, and a JavaScript regular
  expression. Regex runs in a disposable worker with a 3-second limit and
  reports errors or that it was stopped. Possible secrets are masked until
  clicked to reveal; click a row to jump/select the string in the grid.
  Export text or CSV; CSV cells starting =, +, - or @ are prefixed with '.
  FINDINGS DRAWER: click Findings (D toggles the drawer and remembers the last
  tab). Scan looks for Tier 1
  structures: U-Boot uImage (header and data CRC32, declared size), SquashFS
  4.0 (version, block log/size, compressor, size; older and big-endian
  variants reported as low with 'version not parsed'), ELF 32/64 (class,
  endianness, header/table offsets), PE (PE\0\0 at e_lfanew, section count),
  gzip (reserved flag bits), XZ (header CRC32), ZIP (name length, entries
  grouped by the end record into one archive finding), PEM (matching END line,
  certificate/public/private classification) and Device Tree Blob (total size
  and offsets). Tier 2 formats are detected too: JFFS2 nodes (header CRC),
  CramFS in both byte orders, UBI erase-counter and volume-ID headers, UBIFS
  nodes, Zstandard frames, LZ4 frames, bzip2 streams, LZMA-alone streams
  (weak magic: properties byte, dictionary size and size field are checked;
  low confidence), TRX firmware (CRC32), Android boot images, ESP32 and
  ESP8266 images (segments walked and XOR checksum checked), PNG, JPEG, PDF,
  SQLite databases, DER certificates and tar entries. Alignment can be any, 4,
  16, 256 or 4096 (flash); results cap at 10,000 and say so; Cancel keeps what
  was found. Low confidence matches
  (magic only, weak or truncated headers) are hidden until Low confidence is
  ticked. Columns: offset, end, size, type, confidence, details (and address
  when a base map is active); sort, filter
  and search, nested findings are indented under their container. Click a row
  to jump, select the header and shade its named fields; hovering a shaded
  byte shows the field name (for example 'data size'). Actions: Copy details,
  Bookmark (adds its range to bookmarks with Ctrl+B), Carve, Export JSON,
  Export CSV. Carve downloads the finding bytes exactly;
  when the length is unknown (ELF, PE, gzip, XZ) it asks for an end offset and
  suggests the next finding's offset. A carved name taken from a header is
  sanitised (no path separators, control characters or folders). The drawer
  and Inspector can be resized by dragging their dividers; the
  width/height and contrast/endian/map-mode choices are remembered locally.
  TERMINAL COMMANDS: the Hex logic is shared with five commands. hexdump
  <file> [offset] [length] prints 16-byte rows with an ASCII gutter (default
  256 bytes, stopped at 64 KB with a note). strings <file> [-n 4] lists
  strings (minimum length 1-4096, default 4). scan [--all] [--json] <file>
  lists Tier 1 and Tier 2 findings plus custom signatures from
  hex-signatures.json; low-confidence matches are hidden unless --all is
  given; --json prints machine-readable findings. entropy <file> draws a small 32-bin text graph with bits/byte and the
  honest label. carve <file> <offset> <length> <out> copies an exact byte range
  into a new XZvac file without loading it whole; it refuses regions past the
  end of the file, refuses to overwrite the source, asks for -y before
  replacing another existing file, and checks quota through the VFS.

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

export function hexGuideLines(cols: number): string[] {
  const width = Math.max(24, Math.min(cols, 100));
  const lines: string[] = [];
  for (const raw of GUIDE.split('\n')) lines.push(...wrapLine(raw, width));
  return lines;
}
