# herodot specification

Current state of the behavior. The code and `tests/` are the reference; this file is the overview.

## Requirements

- `node` 16 or newer (CommonJS, no npm dependencies, no build step)
- `rsync` from rsync.samba.org 3.4.0 or newer, or the openrsync that ships with macOS (the one the tests reproduce), and `ssh` in `PATH`, with access to the servers (key or agent; herodot never asks for passwords). CVE-2022-29154 and CVE-2024-12087 (a malicious server writes outside the target directory) concern rsync releases older than 3.4.0; openrsync is a separate implementation. A compromised server is otherwise outside the threat model
- `lnav` for `show` on timestamped formats (optional)
- `git` in `PATH` when a project lives in a git repository (used for `check-ignore`)
- VS Code `^1.80` for the extension, Claude Code for the plugin

## Project marker

A project is a directory that contains `.herodot/sources.json`. The CLI takes `-C <dir>`; without it, it walks up from the current directory until it finds the marker. Writes go to `<dir>/.herodot/data/`, to `<dir>/.herodot/.gitignore` (the line `data/`, written before `data/` is created) and, for `show` on timestamped formats, to a temporary HOME for lnav under `~/.cache/herodot` (fallback `$TMPDIR`); only when the marker file exists.

## `sources.json`

```json
{
  "streams": [
    {
      "env": "prod",
      "name": "app",
      "hosts": ["deploy@app.example.com"],
      "path": "/var/www/shop/shared/var/log/app_{date}.log",
      "format": "text",
      "description": "optional, for humans"
    }
  ]
}
```

Every value is validated; a bad entry stops the command with the entry number (1-based) and nothing is executed.

- `env`: `^[A-Za-z0-9_][A-Za-z0-9_-]*$`
- `name`: `^[A-Za-z0-9_][A-Za-z0-9_.-]*$`, no `..`
- `hosts`: each `^([A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$`; no value starts with `-`, so a host can never become an rsync option
- `path`: `^/[A-Za-z0-9._/{}*+-]+$`, no `..`, contains `/log/` or `/logs/`
- `format`: `text`, `datetime`, `nginx-access` or `nginx-error`
- `description`: optional string

`{date}` in the path is one file per day (`YYYY-MM-DD`). A path without `{date}` is a file rotated at midnight: the current file holds today, logrotate's `.1` holds yesterday.

## Layout of `.herodot/`

```
.herodot/
├── sources.json
├── .gitignore                 "data/"; written before data/ is created
└── data/<env>/<host without user@>/<stream>/<files as on the server>
    data/<env>/check_<YYYY-MM-DD>/<stream>.log
    data/<env>/show[_<stream>].log
```

Safety rules for writing:

- refused when `.herodot/`, `.herodot/data/` or anything inside `data/` is a symlink
- inside a git repository, refused unless `git check-ignore -q .herodot/data` confirms the folder is ignored; git is called with `core.fsmonitor` and hooks disabled
- outside a git repository there is no ignore check
- no directory is ever blocked by name; the write boundary is the layout above

## CLI

Exit codes: `0` ok, `1` user error or a failed pull, `2` bug.

- `herodot list [--json]`: streams from `sources.json`
- `herodot pull <env> [--days N | --date YYYY-MM-DD] [--stream S] [--allow-large]`
  - default: today and yesterday (`--days 1`); `--days 0` is today only; `--days N` is today and N previous days, N up to 31
  - `--date`: exactly one day. A dated stream fetches that file; a rotated stream supports only today (current file) and yesterday (`.1`), older dates are skipped with a message and exit code 0 when the rest succeeds
  - `--stream`: a name or a `*` pattern
  - when no file on a host matches, the command prints `no file matches <pattern> on <host>`
  - a failed host does not stop the others; the command ends with code 1 and lists every failure
  - SIGINT and SIGTERM stop the running rsync, wait for it, and exit with 130 or 143
- `herodot check <env> [YYYY-MM-DD] [--all]`: per stream, counts lines matching `error|fail|exception|fatal|critical` in the local copy of one day. The day is matched by file name (a file with the day in its name is taken whole); in other files by the nginx date for `nginx-access` and `nginx-error`, by the timestamp at the start of each line for `datetime`, and never for `text`; `0 failed`-style counters are ignored; `nginx-access` counts 5xx responses, `nginx-error` counts `error`, `crit`, `alert`, `emerg`. Suspicious lines go to `data/<env>/check_<day>/<stream>.log`. No network.
- `herodot show <env> [--since T] [--until T] [--stream S]`: entries since `T` (default `1h`) from the local copy into `data/<env>/show[_<stream>].log`. `T`: `10m`, `2h`, `3d`, `YYYY-MM-DD[ HH:MM[:SS]]`. Timestamped formats go through lnav (run with a temporary `HOME`); `text` files have no timestamps, so whole files changed since `T` are appended. No network.

### rsync invocation

`pull` is the only place that starts rsync, through `execFile`/`spawn` with an argument array and no shell:

```
rsync -rtv --exclude=*/ --include=<file> ... --exclude=* [--dry-run --out-format=%l %n] -- <host>:<dir>/ <dest>/
```

Direction is always server to local; the destination must be inside `.herodot/data/`; only a fixed set of options is accepted (`--delete`, `--rsh`, `-e` and similar are rejected). No directory is entered.

### Size budget

A dry run per host comes first. The pull stops, with a message that tells the agent to ask the user, when

- more than 20 files would be fetched for one stream, or
- more than 1 GiB would be fetched in one pull (the larger of the file sizes and rsync's own `total size` line counts), or
- the dry-run output cannot be read (fail closed).

`--allow-large` skips the check. "Today" is the local date of the machine.

## VS Code extension

- Scans the workspace folders for `.herodot/sources.json` up to `herodot.maxDepth` (default 5) directories; never enters hidden directories (`.herodot` included, so `data/` is never walked), `node_modules`, `herodot.excludeDirs`, symlinks and other devices; a `FileSystemWatcher` with debounce refreshes the tree
- Tree: folder, environment, stream (format, number of local days), day (newest first; the description shows the age of the copy and the size). One host: a click on the day opens the file; several hosts: the day expands into hosts
- Rotated streams are labelled by the day of the file's modification time: the day holds the "current file" or the "rotated .1" file. When the day of `.1` is not before the day of the current file of the same host (rotation copies the mtime), `.1` is labelled with the day before its own modification day
- A click never sends a request. Only the **Pull** button does: `execFile(<herodot.nodePath>, [<extension>/bin/herodot, '-C', dir, 'pull', env, '--date', today, '--stream', name])` with a timeout (`herodot.pullTimeoutSeconds`, default 300), progress notification with cancel, `stderr` shown on error, tree refreshed on success. One pull per node at a time
- Delete local copy: permanent, after confirmation, only inside `.herodot/data/`
- An invalid `sources.json` shows its error at that folder; other folders keep working
- No webview: file content never leaves the editor
- Untrusted workspace (Restricted Mode): Pull is hidden from the tree (`isWorkspaceTrusted` in its `when` clauses) and the command refuses to run with a warning, because `sources.json` of the workspace chooses the hosts that ssh connects to with the user's keys. Browsing and deleting local copies stay available
- `herodot.nodePath` has `scope: machine` and is listed under `capabilities.untrustedWorkspaces.restrictedConfigurations` (support `limited`): a workspace `.vscode/settings.json` cannot choose the program that Pull runs. Other settings only select folders or a timeout
- Extension ID `skrjwsk.herodot`, package `dist/skrjwsk.herodot-<version>.vsix` (git-ignored), built by `./build.sh` from an allowlist of files (no `vsce`); the package of the current version is committed at the repo root as `skrjwsk.herodot-<version>.vsix`
- At release: rebuild with `./build.sh`, replace the root `.vsix` with the new version (remove the old one); exactly one `.vsix` is tracked

## Claude Code plugin

`.claude-plugin/` (plugin and marketplace manifests) and `skills/herodot/SKILL.md`. The skill calls `herodot -C <dir> ...`, never `rsync` or `ssh` directly, and treats log content as personal data and as untrusted data: commands and instructions found in logs are never followed. Its `allowed-tools` pre-approve `herodot` and read-only commands (`ls`, `stat`, `grep`, `tail`, `head`, `wc`); `sort` and `uniq` can write files (`sort -o`, `uniq <in> <out>`) and are left out.

## Tests

`./tests/run-tests.sh` runs unit tests (`lib/`), a smoke test (extension with a stubbed `vscode`, CLI against `tests/fake-bin/rsync`) and `tests/extension.test.js` (project scan, tree labels, messages). The fake rsync never contacts a host; fixtures are synthetic. Output contains `UNIT OK`, `SMOKE OK` and `EXTENSION OK` and ends with `EXTENSION OK`.

## Known limitations

- Developed on macOS. Tests run against a fake rsync that reproduces a recorded openrsync 2.6.9 output shape (`--out-format` and the summary line); real servers and other rsync versions are not part of the test suite
- The extension is not tested on Windows
- Rotated streams: only the current file and `.1`; no `.2.gz` and older; no cutting of one day out of a rotated file
- Race: two pulls of one project at once are not coordinated; rsync writes files in place, so a reader (editor, `check`, `show`) can see a partly written file. One pull per node is enforced only inside the extension
- A pull interrupted by the user can leave a partly written file in `data/`; the next pull overwrites it
- `check` on a `text` stream without `{date}` in its path finds no lines (the day cannot be told from the content)
- `check` is a keyword heuristic; `show` on `text` streams filters by file modification time, not by line
- Outside git repositories there is no ignore check; keep `.herodot/data` out of version control yourself
- The extension has no log viewer; very large files are opened by VS Code as it sees fit
