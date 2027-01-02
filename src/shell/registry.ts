import type { Ctx } from './context';
import type { FlagSpec } from './parser';

export interface Command {
  run(ctx: Ctx): Promise<number>;
}

export type Tier = 'beginner' | 'advanced' | 'developer';
export type Group = 'Files' | 'In and out' | 'System' | 'Terminal' | 'Media' | 'Developer';

export interface Meta {
  name: string;
  alias?: string[];
  tier: Tier;
  group: Group;
  summary: string;
  usage: string;
  note?: string;
  /** Extra detail lines for `help <command>` (plain English). */
  details?: string[];
  flags?: FlagSpec;
  raw?: boolean;
  /** Shown in the short `help` listing. */
  listed?: boolean;
  /** Short label used in the two-column beginner help. */
  label?: string;
  load: () => Promise<{ default: Command }>;
}

import dir from '../commands/dir';
import cd from '../commands/cd';
import pwd from '../commands/pwd';
import md from '../commands/md';
import del from '../commands/del';
import copy from '../commands/copy';
import move from '../commands/move';
import typeCmd from '../commands/type';
import newCmd from '../commands/new';
import notepad from '../commands/notepad';
import start from '../commands/start';
import more from '../commands/more';
import findstr from '../commands/findstr';
import cls from '../commands/cls';
import importCmd from '../commands/import';
import space from '../commands/space';
import size from '../commands/size';
import search from '../commands/search';
import tree from '../commands/tree';
import version from '../commands/version';
import trash from '../commands/trash';
import undelete from '../commands/undelete';
import theme from '../commands/theme';
import font from '../commands/font';
import settings from '../commands/settings';
import reset from '../commands/reset';
import history from '../commands/history';
import echo from '../commands/echo';
import calc from '../commands/calc';
import help from '../commands/help';
import date from '../commands/date';
import recent from '../commands/recent';
import info from '../commands/info';
import share from '../commands/share';
import fileupload from '../commands/fileupload';
import update from '../commands/update';
import perf from '../commands/perf';
import jobs from '../commands/jobs';
import kill from '../commands/kill';

type Loader = (() => Promise<{ default: Command }>) & { builtin?: boolean };

/** Commands loaded with `statik` live in the core worker; the rest are lazy `cmd-*` chunks. */
const statik = (cmd: Command): Loader => {
  const load: Loader = () => Promise.resolve({ default: cmd });
  load.builtin = true;
  return load;
};

export function isBuiltinCommand(meta: Meta): boolean {
  return (meta.load as Loader).builtin === true;
}

export const manifest: Meta[] = [
  // ------------------------------------------------------------------ Files
  {
    name: 'dir', alias: ['ls'], tier: 'beginner', group: 'Files', listed: true, label: 'List files',
    summary: 'List files in a folder', usage: 'dir [folder]',
    note: 'Folders show as <DIR>. Use /a to show hidden files, /b for names only, /s to include subfolders.',
    flags: { a: 'bool', '1': 'bool', r: 'bool', sort: 'string', l: 'bool' },
    load: statik(dir),
  },
  {
    name: 'cd', tier: 'beginner', group: 'Files', listed: true, label: 'Change folder',
    summary: 'Change folder', usage: 'cd [folder]', note: 'cd .. goes up one level. cd alone goes home.',
    load: statik(cd),
  },
  {
    name: 'pwd', tier: 'beginner', group: 'Files', listed: false,
    summary: 'Show where you are', usage: 'pwd', note: 'The prompt shows it too.',
    load: statik(pwd),
  },
  {
    name: 'md', alias: ['mkdir'], tier: 'beginner', group: 'Files', listed: true, label: 'Make a folder',
    summary: 'Make a new folder', usage: 'md <name>', note: 'Quote names with spaces. Missing folders in a path are created for you.',
    flags: { p: 'bool' },
    load: statik(md),
  },
  {
    name: 'del', alias: ['rm'], tier: 'beginner', group: 'Files', listed: true, label: 'Delete',
    summary: 'Deletes a file or folder permanently.', usage: 'del <name>',
    note: "use 'trash <name>' if you might want it back. There is no undo for del.",
    details: ['del <name>           delete a file', 'del -r <folder>      delete a folder and everything in it', 'del -y <name>        do not ask first'],
    flags: { r: 'bool', y: 'bool', q: 'bool' },
    load: statik(del),
  },
  {
    name: 'copy', alias: ['cp'], tier: 'beginner', group: 'Files', listed: true, label: 'Copy',
    summary: 'Makes a copy', usage: 'copy <source> <destination>', note: 'Copies take almost no extra room until changed.',
    flags: { r: 'bool', y: 'bool' },
    load: statik(copy),
  },
  {
    name: 'move', alias: ['mv'], tier: 'beginner', group: 'Files', listed: true, label: 'Move',
    summary: 'Moves a file or folder', usage: 'move <source> <destination>', note: 'The destination folder must already exist.',
    flags: { y: 'bool' },
    load: statik(move),
  },
  {
    name: 'ren', tier: 'beginner', group: 'Files', listed: true, label: 'Rename',
    summary: 'Renames a file or folder in place', usage: 'ren <name> <new name>', note: 'Keep the ending, like .txt. To move something, use move.',
    load: statik(move),
  },
  {
    name: 'type', alias: ['cat'], tier: 'beginner', group: 'Files', listed: true, label: 'Show a text file',
    summary: 'Shows a text file', usage: 'type <file>', note: 'Use more for long files. -n 20 shows the first 20 lines.',
    flags: { n: 'number' },
    load: statik(typeCmd),
  },
  {
    name: 'new', alias: ['touch'], tier: 'beginner', group: 'Files', listed: true, label: 'Make an empty file',
    summary: 'Makes an empty file', usage: 'new <file>', note: 'Existing files are not erased.',
    load: statik(newCmd),
  },
  {
    name: 'notepad', alias: ['edit'], tier: 'beginner', group: 'Files', listed: true, label: 'Edit a text file',
    summary: 'Opens the text editor', usage: 'notepad [file]', note: 'Ctrl+S saves. Esc closes. Files over 2 MB open read-only.',
    load: statik(notepad),
  },
  {
    name: 'nano', tier: 'beginner', group: 'Files', listed: true, label: 'Edit in the terminal',
    summary: 'Edits a text file inside the terminal', usage: 'nano <file>',
    note: '^O saves, ^X exits, ^F searches. Files over 5 MB open read-only.',
    load: () => import('../commands/nano'),
  },
  {
    name: 'trash', tier: 'beginner', group: 'Files', listed: true, label: 'Delete, but recoverable',
    summary: 'Moves files to the trash, or lists the trash', usage: 'trash [name]', note: 'Use undelete to restore. Run trash empty to free the space.',
    load: statik(trash),
  },
  {
    name: 'undelete', tier: 'beginner', group: 'Files', listed: false,
    summary: 'Restores a file from the trash', usage: 'undelete <name>',
    note: 'undelete --purge empties the trash.',
    flags: { purge: 'bool', y: 'bool' },
    load: statik(undelete),
  },
  {
    name: 'start', alias: ['open'], tier: 'beginner', group: 'Files', listed: true, label: 'Open a preview',
    summary: 'Opens a preview of a file or the full user guide', usage: 'start <file> | start guide',
    note: "Esc closes the preview. HTML and SVG are shown safely, never run. 'start guide' opens this full guide in the pager.",
    load: statik(start),
  },
  {
    name: 'more', alias: ['less'], tier: 'beginner', group: 'Files', listed: true, label: 'Read page by page',
    summary: 'Shows a text file one page at a time', usage: 'more <file>', note: 'Space is next page, b is back, / searches, q quits.',
    load: statik(more),
  },
  {
    name: 'hex', tier: 'beginner', group: 'Files', listed: true, label: 'Open the Hex Analyser',
    summary: 'Opens any file in the Hex Analyser tab', usage: 'hex <file> [offset]',
    note: 'Opens read-only. Offset accepts decimal, 0x hex or a suffix like 64K or 2M.',
    load: () => import('../commands/hex'),
  },
  {
    name: 'findstr', alias: ['grep'], tier: 'beginner', group: 'Files', listed: false,
    summary: 'Finds text inside a file', usage: 'findstr <text> <file>', note: "Capitals don't matter unless you add -s. -E uses a regular expression.",
    flags: { s: 'bool', E: 'bool', i: 'bool', r: 'bool', v: 'bool' },
    load: statik(findstr),
  },
  {
    name: 'info', tier: 'beginner', group: 'Files', listed: false,
    summary: 'Shows details about a file', usage: 'info <file>',
    flags: { json: 'bool' },
    load: statik(info),
  },
  {
    name: 'size', alias: ['du'], tier: 'beginner', group: 'System', listed: true, label: 'How big a folder is',
    summary: 'Shows how big a folder is', usage: 'size [folder]', note: 'Prints the total and the five biggest entries.',
    load: statik(size),
  },
  {
    name: 'recent', tier: 'beginner', group: 'Files', listed: false,
    summary: 'Lists recently changed files', usage: 'recent [count]', note: 'Shows the last 10 by default.',
    load: statik(recent),
  },

  // ------------------------------------------------------------- In and out
  {
    name: 'import', alias: ['upload'], tier: 'beginner', group: 'In and out', listed: true, label: 'Add files from your computer',
    summary: 'Adds files from your computer', usage: 'import [folder]', note: 'Needs fileupload true. Use --folder to bring in a whole folder.',
    flags: { folder: 'bool' },
    load: statik(importCmd),
  },
  {
    name: 'download', alias: ['export'], tier: 'beginner', group: 'In and out', listed: true, label: 'Save a file to your computer',
    summary: 'Saves a file to your computer', usage: 'download <name>',
    note: "Look in Downloads. 'download name at folder' picks a file from a folder; 'download backup full' zips everything.",
    raw: true,
    load: () => import('../commands/download'),
  },
  {
    name: 'fileupload', tier: 'beginner', group: 'In and out', listed: true, label: 'Turn uploading on or off',
    summary: 'Turns file uploading on or off for this tab', usage: 'fileupload true|false',
    note: 'Uploads start off in every tab. It also gates restore.',
    raw: true,
    load: statik(fileupload),
  },
  {
    name: 'backup', tier: 'beginner', group: 'In and out', listed: true, label: 'Save everything as one zip',
    summary: 'Saves your files and a manifest as one zip', usage: 'backup', note: 'Do this now and then. restores only your own files, never system folders.',
    load: () => import('../commands/backup'),
  },
  {
    name: 'restore', tier: 'beginner', group: 'In and out', listed: true, label: 'Load a backup',
    summary: 'Loads files from an XZvac backup zip', usage: 'restore', note: 'Asks before changing anything. Needs fileupload true.',
    flags: { 'in-place': 'bool', y: 'bool' },
    load: () => import('../commands/restore'),
  },
  {
    name: 'share', tier: 'beginner', group: 'In and out', listed: false,
    summary: 'Copies a temporary local link to a file', usage: 'share <file>', note: 'The link works only in this browser while this tab is open. Never for HTML or SVG.',
    load: statik(share),
  },

  // ---------------------------------------------------------------- System
  {
    name: 'space', alias: ['df'], tier: 'beginner', group: 'System', listed: true, label: 'How much room is left',
    summary: 'Shows how much room is left', usage: 'space', note: 'The browser may allow less than 20 GB.',
    load: statik(space),
  },
  {
    name: 'search', alias: ['find'], tier: 'beginner', group: 'System', listed: true, label: 'Find a file',
    summary: 'Finds files by name', usage: 'search <text>', note: 'Looks in all folders below here. Also takes --type, --size and --mtime.',
    raw: true,
    load: statik(search),
  },
  {
    name: 'tree', tier: 'beginner', group: 'System', listed: true, label: 'Picture of your folders',
    summary: 'Draws your folders as a tree', usage: 'tree [folder]', note: 'tree -L 2 limits depth.',
    flags: { L: 'number', 'all-text': 'bool', out: 'string', files: 'bool' },
    load: statik(tree),
  },
  {
    name: 'summary', tier: 'beginner', group: 'System', listed: true, label: 'What changed',
    summary: 'Shows what changed since the last checkpoint', usage: 'summary [file | <a> <b>] [--json | --markdown] [--out <file>]',
    note: 'Deterministic rules only: no model, no network. Counts and line numbers come from the diff engine; words are suggestions. --json and --markdown emit machine-readable reports; add --out <file> to save one under /home/user.',
    raw: true,
    load: () => import('../commands/summary'),
  },
  {
    name: 'commit', tier: 'beginner', group: 'System', listed: true, label: 'Save a checkpoint',
    summary: 'Saves a checkpoint with a message', usage: 'commit [-m "message"]',
    note: 'Without -m, a rule-built Conventional Commit message is suggested from the diff for you to accept or edit.',
    flags: { m: 'string', y: 'bool' },
    load: () => import('../commands/commit'),
  },
  {
    name: 'prompt', tier: 'beginner', group: 'System', listed: true, label: 'Build a context prompt',
    summary: 'Opens the Context Prompt Builder for any AI chat',
    usage: 'prompt [file] [--copy] [--preset review] [--tokens 8k] [--out file]',
    note: 'Builds a Markdown prompt from the diff and works offline; nothing is sent anywhere. Code-changing presets ask for a unified diff that Apply patch can use.',
    raw: true,
    load: () => import('../commands/prompt'),
  },
  {
    name: 'check', alias: ['syscheck'], tier: 'beginner', group: 'System', listed: true, label: 'Test that everything works',
    summary: 'Tests that everything works', usage: 'check', note: 'Runs in the independent verify worker. WARN is usually fine. --json prints machine-readable results.',
    flags: { json: 'bool', out: 'string' },
    load: () => import('../commands/check'),
  },
  {
    name: 'verify', tier: 'beginner', group: 'System', listed: true, label: 'Check files, assets and storage',
    summary: 'Verifies the app, every fetched file and all filesystem data',
    usage: 'verify [--deep] [--json] [--out file]',
    note: "Runs in the independent verify worker: browser checks, every precached file, the index, blobs, checkpoints and the journal. --deep hashes every referenced blob and validates checkpoint metadata. 'check' runs only the browser checks.",
    flags: { json: 'bool', deep: 'bool', out: 'string' },
    load: () => import('../commands/verify'),
  },
  {
    name: 'bios', tier: 'beginner', group: 'System', listed: true, label: 'Open the setup screen',
    summary: 'Opens the full-screen BIOS setup utility immediately', usage: 'bios [--quick] [--theme gray|blue]',
    note: 'Full screen: Boot settings, your own aliases, enabling/disabling commands, storage tools and wiping everything for a new slate. --quick prints only the checks.',
    flags: { quick: 'bool', setup: 'bool', theme: 'string' },
    load: () => import('../commands/bios'),
  },
  {
    name: 'version', alias: ['about', 'ver'], tier: 'beginner', group: 'System', listed: false,
    summary: 'Shows version details', usage: 'version', note: 'Includes the build hash, renderer and isolation state.',
    load: statik(version),
  },
  {
    name: 'builds', tier: 'beginner', group: 'System', listed: false,
    summary: 'Lists saved builds and the active version', usage: 'builds',
    note: 'Saved builds are released XZvac versions you can switch to with change version.',
    load: () => import('../commands/builds'),
  },
  {
    name: 'change', tier: 'beginner', group: 'System', listed: false,
    summary: 'Changes a setting, like the active build version', usage: 'change version vx.x.x',
    note: 'change version switches between saved builds, for example: change version v1.0.2.',
    load: () => import('../commands/change'),
  },
  {
    name: 'date', tier: 'beginner', group: 'Terminal', listed: false,
    summary: 'Prints the local date and time', usage: 'date', load: statik(date),
  },

  // -------------------------------------------------------------- Terminal
  {
    name: 'theme', tier: 'beginner', group: 'Terminal', listed: true, label: 'Change colours',
    summary: 'Changes the colour theme', usage: 'theme [cmd|light|amber|green]', note: 'With no name, lists the themes.',
    load: statik(theme),
  },
  {
    name: 'font', tier: 'beginner', group: 'Terminal', listed: true, label: 'Change text size',
    summary: 'Changes the text size (the font is always IBM VGA)', usage: 'font +2', note: 'font +2 makes text bigger, font -1 smaller. XZvac always uses the IBM VGA 8x16 font.',
    raw: true,
    load: statik(font),
  },
  {
    name: 'cls', alias: ['clear'], tier: 'beginner', group: 'Terminal', listed: true, label: 'Clear the screen',
    summary: 'Clears the screen', usage: 'cls', note: 'Files are not touched.',
    load: statik(cls),
  },
  {
    name: 'history', tier: 'beginner', group: 'Terminal', listed: true, label: 'What you typed before',
    summary: 'Shows what you typed before', usage: 'history', note: 'history -c clears it. !12 reruns line 12.',
    flags: { c: 'bool', n: 'number' },
    load: statik(history),
  },
  {
    name: 'launch', tier: 'beginner', group: 'Terminal', listed: true, label: 'Open a tool in a new tab',
    summary: 'Opens IDE, Media player, Summariser, Hex Analyser or Toolkit in a new tab',
    usage: 'launch newtab <ide | media player | summariser | hex analyser | toolkit>',
    note: 'The command line tab stays open. You can also use the + button in the tab bar.',
    load: () => import('../commands/launch'),
  },
  {
    name: 'settings', tier: 'beginner', group: 'Terminal', listed: false,
    summary: 'Lists or changes settings', usage: 'settings [key value]', note: 'settings alone lists every setting with its current value.',
    raw: true,
    load: statik(settings),
  },
  {
    name: 'help', tier: 'beginner', group: 'Terminal', listed: false,
    summary: 'Shows help for commands', usage: 'help [command]', note: 'help --all lists the advanced commands. Type ? as a shortcut.',
    raw: true,
    load: statik(help),
  },
  {
    name: 'echo', tier: 'beginner', group: 'Terminal', listed: false,
    summary: 'Prints its arguments', usage: 'echo <text>', raw: true,
    load: statik(echo),
  },
  {
    name: 'calc', tier: 'beginner', group: 'Terminal', listed: false,
    summary: 'Calculates a sum', usage: 'calc 12*7+3', note: 'Supports + - * / % ** and parentheses.', raw: true,
    load: statik(calc),
  },
  {
    name: 'reset', tier: 'beginner', group: 'System', listed: false,
    summary: 'Permanently deletes everything XZvac stores', usage: 'reset', note: "Requires typing ERASE. -y does not bypass it. Run 'backup' first.",
    raw: true,
    load: statik(reset),
  },
  {
    name: 'memory', tier: 'beginner', group: 'System', listed: false,
    summary: 'Shows memory use', usage: 'memory', note: 'Idle target: under 70 MB as measured by measureUserAgentSpecificMemory.',
    load: () => import('../commands/memory'),
  },
  {
    name: 'update', tier: 'beginner', group: 'System', listed: false,
    summary: 'Restarts with a waiting app version', usage: 'update', note: 'Only works when a new version has been downloaded in the background.',
    load: statik(update),
  },
  {
    name: 'perf', tier: 'beginner', group: 'System', listed: false,
    summary: 'Shows measured performance numbers', usage: 'perf', note: 'Shows "not measured yet" instead of zero when there is no data.',
    load: statik(perf),
  },
  {
    name: 'jobs', alias: ['tasklist'], tier: 'beginner', group: 'System', listed: false,
    summary: 'Lists running jobs', usage: 'jobs', load: statik(jobs),
  },
  {
    name: 'kill', alias: ['taskkill'], tier: 'beginner', group: 'System', listed: false,
    summary: 'Stops a running job', usage: 'kill <id>', raw: true, load: statik(kill),
  },

  // ----------------------------------------------------------- Advanced: files
  { name: 'stat', tier: 'advanced', group: 'Files', summary: 'Shows every inode field, including blob ID', usage: 'stat <path>', load: () => import('../commands/advanced/stat') },
  { name: 'head', tier: 'advanced', group: 'Files', summary: 'Shows the first lines of a file', usage: 'head [-n 20] <file>', flags: { n: 'number' }, load: () => import('../commands/advanced/head') },
  { name: 'tail', tier: 'advanced', group: 'Files', summary: 'Shows the last lines of a file', usage: 'tail [-n 20] <file>', flags: { n: 'number', f: 'bool' }, load: () => import('../commands/advanced/tail') },
  { name: 'wc', tier: 'advanced', group: 'Files', summary: 'Counts lines, words and bytes', usage: 'wc <file>', load: () => import('../commands/advanced/wc') },
  { name: 'sort', tier: 'advanced', group: 'Files', summary: 'Sorts the lines of a text file', usage: 'sort [-r] [-n] <file>', flags: { r: 'bool', n: 'bool', u: 'bool' }, load: () => import('../commands/advanced/sort') },
  { name: 'uniq', tier: 'advanced', group: 'Files', summary: 'Removes adjacent duplicate lines', usage: 'uniq [-c] <file>', flags: { c: 'bool' }, load: () => import('../commands/advanced/uniq') },
  { name: 'diff', tier: 'advanced', group: 'Files', summary: 'Compares two text files', usage: 'diff <a> <b>', note: 'Limit: 5 MB per file.', flags: { u: 'bool' }, load: () => import('../commands/advanced/diff') },
  { name: 'link', tier: 'advanced', group: 'Files', summary: 'Gives a file a second name sharing the same bytes', usage: 'link <file> <new name>', note: 'Two inodes share one blob, copy-on-write. Not a real OPFS hard link.', load: () => import('../commands/advanced/link') },
  { name: 'fsck', alias: ['chkdsk'], tier: 'advanced', group: 'Files', summary: 'Checks blob and index integrity', usage: 'fsck [--repair]', flags: { repair: 'bool', json: 'bool' }, load: () => import('../commands/advanced/fsck') },
  { name: 'apply', tier: 'advanced', group: 'Files', summary: 'Applies a unified-diff reply (from a file) after a checkpoint', usage: 'apply <reply.txt>', note: 'Extracts ```diff blocks, checks every hunk first, saves a checkpoint, then applies. If any hunk fails nothing is changed.', raw: true, load: () => import('../commands/apply') },
  { name: 'hash', tier: 'advanced', group: 'Files', summary: 'Computes SHA-256 of a file on demand', usage: 'hash <file>', load: () => import('../commands/advanced/hash') },
  { name: 'hexdump', tier: 'advanced', group: 'Files', summary: 'Prints bytes as hex rows in the terminal', usage: 'hexdump <file> [offset] [length]', load: () => import('../commands/advanced/hexdump') },
  { name: 'strings', tier: 'advanced', group: 'Files', summary: 'Lists strings in a file', usage: 'strings <file> [-n 4]', flags: { n: 'number' }, load: () => import('../commands/advanced/strings') },
  { name: 'scan', tier: 'advanced', group: 'Files', summary: 'Lists binary structure findings (Tier 1, Tier 2 and custom)', usage: 'scan [--all] [--json] <file>', flags: { all: 'bool', json: 'bool' }, load: () => import('../commands/advanced/scan') },
  { name: 'entropy', tier: 'advanced', group: 'Files', summary: 'Draws a small text entropy graph', usage: 'entropy <file>', load: () => import('../commands/advanced/entropy') },
  { name: 'carve', tier: 'advanced', group: 'Files', summary: 'Copies a byte range into a new XZvac file', usage: 'carve <file> <offset> <length> <out>', flags: { y: 'bool' }, load: () => import('../commands/advanced/carve') },
  { name: 'dupes', tier: 'advanced', group: 'Files', summary: 'Finds duplicate files by size, head and full hash', usage: 'dupes [folder]', load: () => import('../commands/advanced/dupes') },

  // ----------------------------------------------------------- Advanced: system
  { name: 'bench', tier: 'advanced', group: 'System', summary: 'Measures real disk, image, cat, tree, memory, boot and diff-engine speed', usage: 'bench write --files 50 --size 5MB', raw: true, load: () => import('../commands/bench') },
  { name: 'net', tier: 'advanced', group: 'System', summary: 'Shows the online state and connection hints', usage: 'net', load: () => import('../commands/net') },
  { name: 'ping', tier: 'advanced', group: 'System', summary: 'Times HTTPS requests to the XZvac host (not ICMP)', usage: 'ping [-c 4]', flags: { c: 'number', w: 'number' }, load: () => import('../commands/advanced/ping') },
  { name: 'mount', tier: 'advanced', group: 'System', summary: 'Shows the storage backends in use', usage: 'mount', load: () => import('../commands/mount') },
  { name: 'env', tier: 'advanced', group: 'System', summary: 'Shows HOME, USER, PWD and version', usage: 'env', load: () => import('../commands/env') },
  { name: 'which', tier: 'advanced', group: 'System', summary: 'Says whether a command is built in or a lazy chunk', usage: 'which <command>', load: () => import('../commands/which') },
  { name: 'log', tier: 'advanced', group: 'System', summary: 'Shows the on-device system log', usage: 'log [--tail 50] [--level warn] [--commits]', flags: { tail: 'number', level: 'string', commits: 'bool' }, load: () => import('../commands/log') },
  { name: 'sysinfo', tier: 'advanced', group: 'System', summary: 'One-screen system summary', usage: 'sysinfo', load: () => import('../commands/advanced/sysinfo') },
  { name: 'trace', tier: 'advanced', group: 'Developer', summary: 'Prints per-phase timings for one command', usage: 'trace <command...>', raw: true, load: () => import('../commands/advanced/trace') },
  { name: 'replay', tier: 'developer', group: 'Developer', summary: 'Runs a script file, one command per line', usage: 'replay script.xzc', load: () => import('../commands/advanced/replay') },
  { name: 'eval', tier: 'developer', group: 'Developer', summary: 'Runs JavaScript in a disposable worker (needs debug on)', usage: 'eval <js>', note: 'Asks once per session. Network blocked by the worker CSP. Never runs from replay.', raw: true, load: () => import('../commands/advanced/eval') },
  { name: 'debug', tier: 'developer', group: 'Developer', summary: 'Turns developer mode on or off', usage: 'debug on|off', raw: true, load: () => import('../commands/debug') },

  // ----------------------------------------------------------------- Media
  { name: 'probe', tier: 'advanced', group: 'Media', summary: 'Reads image and media headers without decoding', usage: 'probe <file>', flags: { json: 'bool' }, load: () => import('../commands/advanced/probe') },
  { name: 'convert', tier: 'advanced', group: 'Media', summary: 'Converts an image to webp, jpeg or png', usage: 'convert <src> <dst> [--format webp|jpeg|png] [--quality 0.8] [--max-dim 1920]', flags: { format: 'string', quality: 'number', 'max-dim': 'number', y: 'bool' }, load: () => import('../commands/convert') },
  { name: 'optimize', tier: 'advanced', group: 'Media', summary: 'Estimates or performs WebP conversion of images', usage: 'optimize [--dry-run] [folder]', flags: { 'dry-run': 'bool', y: 'bool' }, load: () => import('../commands/optimize') },
  { name: 'thumbnail', tier: 'advanced', group: 'Media', summary: 'Creates a thumbnail JPEG using the image worker pool', usage: 'thumbnail <image> [--size 256]', flags: { size: 'number' }, load: () => import('../commands/thumbnail') },
  { name: 'ascii', tier: 'advanced', group: 'Media', summary: 'Draws an image as ASCII art in the terminal', usage: 'ascii <image>', flags: { cols: 'number' }, load: () => import('../commands/ascii') },
  { name: 'rotate', tier: 'advanced', group: 'Media', summary: 'Rotates an image by 90, 180 or 270 degrees', usage: 'rotate <image> <degrees>', load: () => import('../commands/advanced/rotate') },

  // ----------------------------------------------------------------- Extras
  { name: 'skull', tier: 'advanced', group: 'Terminal', summary: 'Shows the splash art again', usage: 'skull', load: () => import('../commands/skull') },
  { name: 'color', tier: 'advanced', group: 'Terminal', summary: 'Changes colours cmd-style: color 0a', usage: 'color [0a]', raw: true, load: () => import('../commands/color') },
  { name: 'title', tier: 'advanced', group: 'Terminal', summary: 'Changes the window title', usage: 'title <text>', raw: true, load: () => import('../commands/title') },
  { name: 'matrix', tier: 'advanced', group: 'Terminal', summary: 'Character rain; any key stops', usage: 'matrix', load: () => import('../commands/matrix') },
  { name: 'beep', tier: 'advanced', group: 'Terminal', summary: 'Short PC-speaker tone when sound is on', usage: 'beep', load: () => import('../commands/beep') },
  { name: 'tour', tier: 'advanced', group: 'Terminal', summary: 'Five-step guided lesson, opt-in only', usage: 'tour', load: () => import('../commands/advanced/tour') },
];

export const lookup = new Map<string, Meta>(
  manifest.flatMap((m) => [m.name, ...(m.alias ?? [])].map((n) => [n, m] as const)),
);

export function canonicalName(meta: Meta): string {
  return meta.name;
}

/** Full help text for one command. */
export function helpFor(meta: Meta): string {
  const lines: string[] = [];
  lines.push(`${meta.name} - ${meta.summary}${/[.!?]$/.test(meta.summary) ? '' : '.'}`);
  lines.push('');
  if (meta.details) for (const d of meta.details) lines.push(`  ${d}`);
  else lines.push(`  ${meta.usage}`);
  if (meta.alias?.length) lines.push('', `  Also called: ${meta.alias.join(', ')}`);
  if (meta.note) lines.push('', `${meta.tier === 'beginner' && meta.name !== 'import' && meta.name !== 'share' && meta.name !== 'commit' && meta.name !== 'notepad' && meta.name !== 'nano' && meta.name !== 'fileupload' && meta.name !== 'bios' ? 'Tip: ' : 'Note: '}${meta.note}`);
  return lines.join('\n') + '\n';
}
