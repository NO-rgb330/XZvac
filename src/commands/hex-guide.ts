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
  Read-only for now. Open lists files in XZvac; From PC or dropping a file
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
  when the limit is reached. Search is read-only; replace arrives with editing.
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
  and offsets). Alignment can be any, 4, 16, 256 or 4096 (flash); results cap
  at 10,000 and say so; Cancel keeps what was found. Low confidence matches
  (magic only, weak or truncated headers) are hidden until Low confidence is
  ticked. Columns: offset, end, size, type, confidence, details; sort, filter
  and search, nested findings are indented under their container. Click a row
  to jump, select the header and shade its named fields; hovering a shaded
  byte shows the field name (for example 'data size'). Actions: Copy details,
  Carve, Export JSON, Export CSV. Carve downloads the finding bytes exactly;
  when the length is unknown (ELF, PE, gzip, XZ) it asks for an end offset and
  suggests the next finding's offset. A carved name taken from a header is
  sanitised (no path separators, control characters or folders). The drawer
  and Inspector can be resized by dragging their dividers; the
  width/height and contrast/endian/map-mode choices are remembered locally.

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
