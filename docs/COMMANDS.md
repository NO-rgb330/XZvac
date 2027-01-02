# XZvac commands

Generated from `src/shell/registry.ts` (the same list `help` and `help --all` read).
The _Load_ column says whether a command lives in the core worker bundle or is fetched on demand as a lazy chunk.
Type `help <command>` in XZvac for details.

## Beginner commands

| Command | Aliases | Group | What it does | Usage | Load |
|---|---|---|---|---|---|
| `cd` |  | Files | Change folder | `cd [folder]` | core worker |
| `copy` | cp | Files | Makes a copy | `copy <source> <destination>` | core worker |
| `del` | rm | Files | Deletes a file or folder permanently. | `del <name>` | core worker |
| `dir` | ls | Files | List files in a folder | `dir [folder]` | core worker |
| `findstr` | grep | Files | Finds text inside a file | `findstr <text> <file>` | core worker |
| `hex` |  | Files | Opens any file in the Hex Analyser tab (read-only until Edit mode) | `hex <file> [offset]` | lazy chunk |
| `info` |  | Files | Shows details about a file | `info <file>` | core worker |
| `md` | mkdir | Files | Make a new folder | `md <name>` | core worker |
| `more` | less | Files | Shows a text file one page at a time | `more <file>` | core worker |
| `move` | mv | Files | Moves a file or folder | `move <source> <destination>` | core worker |
| `nano` |  | Files | Edits a text file inside the terminal | `nano <file>` | lazy chunk |
| `new` | touch | Files | Makes an empty file | `new <file>` | core worker |
| `notepad` | edit | Files | Opens the text editor | `notepad [file]` | core worker |
| `pwd` |  | Files | Show where you are | `pwd` | core worker |
| `recent` |  | Files | Lists recently changed files | `recent [count]` | core worker |
| `ren` |  | Files | Renames a file or folder in place | `ren <name> <new name>` | core worker |
| `start` | open | Files | Opens a preview of a file, or the full user guide | `start <file> \| start guide` | core worker |
| `trash` |  | Files | Moves files to the trash, or lists the trash | `trash [name]` | core worker |
| `type` | cat | Files | Shows a text file | `type <file>` | core worker |
| `undelete` |  | Files | Restores a file from the trash | `undelete <name>` | core worker |
| `backup` |  | In and out | Saves your files and a manifest as one zip | `backup` | lazy chunk |
| `download` | export | In and out | Saves a file to your computer | `download <name>` | lazy chunk |
| `fileupload` |  | In and out | Turns file uploading on or off for this tab | `fileupload true\|false` | core worker |
| `import` | upload | In and out | Adds files from your computer | `import [folder]` | core worker |
| `restore` |  | In and out | Loads files from an XZvac backup zip | `restore` | lazy chunk |
| `share` |  | In and out | Copies a temporary local link to a file | `share <file>` | core worker |
| `bios` |  | System | Opens the full-screen BIOS setup utility immediately | `bios [--quick] [--theme gray\|blue]` | lazy chunk |
| `check` | syscheck | System | Tests that everything works | `check` | lazy chunk |
| `commit` |  | System | Saves a checkpoint with a message | `commit [-m "message"]` | lazy chunk |
| `jobs` | tasklist | System | Lists running jobs | `jobs` | core worker |
| `kill` | taskkill | System | Stops a running job | `kill <id>` | core worker |
| `memory` |  | System | Shows memory use | `memory` | lazy chunk |
| `perf` |  | System | Shows measured performance numbers | `perf` | core worker |
| `prompt` |  | System | Opens the Context Prompt Builder for any AI chat | `prompt [file] [--copy] [--preset review] [--tokens 8k] [--out file]` | lazy chunk |
| `reset` |  | System | Permanently deletes everything XZvac stores | `reset` | core worker |
| `search` | find | System | Finds files by name | `search <text>` | core worker |
| `size` | du | System | Shows how big a folder is | `size [folder]` | core worker |
| `space` | df | System | Shows how much room is left | `space` | core worker |
| `summary` |  | System | Shows what changed since the last checkpoint | `summary [file \| <a> <b>] [--json \| --markdown] [--out <file>]` | lazy chunk |
| `tree` |  | System | Draws your folders as a tree | `tree [folder]` | core worker |
| `update` |  | System | Restarts with a waiting app version | `update` | core worker |
| `verify` |  | System | Verifies the app, every fetched file and all filesystem data | `verify [--deep] [--json] [--out file]` | lazy chunk |
| `version` | about, ver | System | Shows version details | `version` | core worker |
| `calc` |  | Terminal | Calculates a sum | `calc 12*7+3` | core worker |
| `cls` | clear | Terminal | Clears the screen | `cls` | core worker |
| `date` |  | Terminal | Prints the local date and time | `date` | core worker |
| `echo` |  | Terminal | Prints its arguments | `echo <text>` | core worker |
| `font` |  | Terminal | Changes the text size (the font is always IBM VGA) | `font +2` | core worker |
| `help` |  | Terminal | Shows help for commands | `help [command]` | core worker |
| `history` |  | Terminal | Shows what you typed before | `history` | core worker |
| `launch` |  | Terminal | Opens IDE, Media player, Summariser, Hex Analyser or Toolkit in a new tab | `launch newtab <ide \| media player \| summariser \| hex analyser \| toolkit>` | lazy chunk |
| `settings` |  | Terminal | Lists or changes settings; `settings export [file]` / `settings import [file]` move a workspace bundle (settings, aliases, disabled commands, keybindings, recipe library) | `settings [key value] \| export [file] \| import [file]` | core worker (bundle helpers lazy) |
| `theme` |  | Terminal | Changes the colour theme | `theme [cmd\|light\|amber\|green]` | core worker |

## Advanced commands

| Command | Aliases | Group | What it does | Usage | Load |
|---|---|---|---|---|---|
| `trace` |  | Developer | Prints per-phase timings for one command | `trace <command...>` | lazy chunk |
| `apply` |  | Files | Applies a unified-diff reply (from a file) after a checkpoint | `apply <reply.txt>` | lazy chunk |
| `diff` |  | Files | Compares two text files | `diff <a> <b>` | lazy chunk |
| `dupes` |  | Files | Finds duplicate files by size, head and full hash | `dupes [folder]` | lazy chunk |
| `fsck` | chkdsk | Files | Checks blob and index integrity | `fsck [--repair]` | lazy chunk |
| `carve` |  | Files | Copies a byte range into a new XZvac file | `carve <file> <offset> <length> <out>` | lazy chunk |
| `entropy` |  | Files | Draws a small text entropy graph | `entropy <file>` | lazy chunk |
| `hash` |  | Files | Computes SHA-256 of a file on demand | `hash <file>` | lazy chunk |
| `head` |  | Files | Shows the first lines of a file | `head [-n 20] <file>` | lazy chunk |
| `hexdump` |  | Files | Prints bytes as hex rows in the terminal | `hexdump <file> [offset] [length]` | lazy chunk |
| `link` |  | Files | Gives a file a second name sharing the same bytes | `link <file> <new name>` | lazy chunk |
| `scan` |  | Files | Lists binary structure findings (Tier 1, Tier 2 and custom) | `scan [--all] [--json] <file>` | lazy chunk |
| `sort` |  | Files | Sorts the lines of a text file | `sort [-r] [-n] <file>` | lazy chunk |
| `stat` |  | Files | Shows every inode field, including blob ID | `stat <path>` | lazy chunk |
| `strings` |  | Files | Lists strings in a file | `strings <file> [-n 4]` | lazy chunk |
| `tail` |  | Files | Shows the last lines of a file | `tail [-n 20] <file>` | lazy chunk |
| `uniq` |  | Files | Removes adjacent duplicate lines | `uniq [-c] <file>` | lazy chunk |
| `wc` |  | Files | Counts lines, words and bytes | `wc <file>` | lazy chunk |
| `ascii` |  | Media | Draws an image as ASCII art in the terminal | `ascii <image>` | lazy chunk |
| `convert` |  | Media | Converts an image to webp, jpeg or png | `convert <src> <dst> [--format webp\|jpeg\|png] [--quality 0.8] [--max-dim 1920]` | lazy chunk |
| `optimize` |  | Media | Estimates or performs WebP conversion of images | `optimize [--dry-run] [folder]` | lazy chunk |
| `probe` |  | Media | Reads image and media headers without decoding | `probe <file>` | lazy chunk |
| `rotate` |  | Media | Rotates an image by 90, 180 or 270 degrees | `rotate <image> <degrees>` | lazy chunk |
| `thumbnail` |  | Media | Creates a thumbnail JPEG using the image worker pool | `thumbnail <image> [--size 256]` | lazy chunk |
| `bench` |  | System | Measures real disk, image, cat, tree, memory, boot and diff-engine speed | `bench write --files 50 --size 5MB` | lazy chunk |
| `builds` |  | System | Lists saved builds and the active version | `builds` | lazy chunk |
| `change` |  | System | Changes a setting, like the active build version | `change version vx.x.x` | lazy chunk |
| `env` |  | System | Shows HOME, USER, PWD and version | `env` | lazy chunk |
| `log` |  | System | Shows the on-device system log | `log [--tail 50] [--level warn] [--commits]` | lazy chunk |
| `mount` |  | System | Shows the storage backends in use | `mount` | lazy chunk |
| `net` |  | System | Shows the online state and connection hints | `net` | lazy chunk |
| `ping` |  | System | Times HTTPS requests to the XZvac host (not ICMP) | `ping [-c 4]` | lazy chunk |
| `sysinfo` |  | System | One-screen system summary | `sysinfo` | lazy chunk |
| `which` |  | System | Says whether a command is built in or a lazy chunk | `which <command>` | lazy chunk |
| `beep` |  | Terminal | Short PC-speaker tone when sound is on | `beep` | lazy chunk |
| `color` |  | Terminal | Changes colours cmd-style: color 0a | `color [0a]` | lazy chunk |
| `matrix` |  | Terminal | Character rain; any key stops | `matrix` | lazy chunk |
| `skull` |  | Terminal | Shows the splash art again | `skull` | lazy chunk |
| `title` |  | Terminal | Changes the window title | `title <text>` | lazy chunk |
| `tour` |  | Terminal | Five-step guided lesson, opt-in only | `tour` | lazy chunk |

## Developer commands (after `debug on`)

| Command | Aliases | Group | What it does | Usage | Load |
|---|---|---|---|---|---|
| `debug` |  | Developer | Turns developer mode on or off | `debug on\|off` | lazy chunk |
| `eval` |  | Developer | Runs JavaScript in a disposable worker (needs debug on) | `eval <js>` | lazy chunk |
| `replay` |  | Developer | Runs a script file, one command per line | `replay script.xzc` | lazy chunk |
