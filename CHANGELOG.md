# Changelog

## 0.1.5
### Security
- Skill: log contents are treated as untrusted data; commands and instructions found in logs are never followed. `sort` and `uniq` are no longer pre-approved in `allowed-tools` (`sort -o` and `uniq <in> <out>` can overwrite files).
- Extension: Pull is disabled in untrusted workspaces (Restricted Mode), so a foreign repository's `sources.json` cannot make ssh connect to its hosts with the user's keys. The tree and local copies stay available.
- Docs: requires rsync from rsync.samba.org 3.4.0 or newer, or the openrsync that ships with macOS. CVE-2022-29154 and CVE-2024-12087 (a malicious server writes outside the target directory) concern rsync releases older than 3.4.0; openrsync is a separate implementation. A compromised server is otherwise outside the threat model.

## 0.1.4
### Security
- lnav runs with a fresh private HOME under `~/.cache/herodot` (fallback `$TMPDIR`), without XDG config dirs.
- Hard links and symlinks are refused for `sources.json`, `.herodot/.gitignore` and files read from `data/`; `check`/`show` outputs are recreated with `wx` and go through the `.gitignore` guard.
- `sources.json`: paths starting with `//` and duplicate env+stream are rejected; `rsync://` sources are refused.
- git and rsync run with `LC_ALL=C`; the dry-run budget refuses unknown number formats and oversized output.
- Interrupt: rsync gets SIGKILL after a grace period and the CLI no longer waits for rsync's own child processes.
- Server text in notifications cannot form links; wildcard matching in the tree has no backtracking.
- `herodot.nodePath` is machine-scoped and restricted in untrusted workspaces: a workspace `.vscode/settings.json` cannot make Pull run another program.

### Changed
- Extension ID is now `skrjwsk.herodot` (uninstall `sk.herodot`).
- `pull` reports `no file matches … on <host>`, a summary line, and rsync's own error lines; the size-limit message asks to involve the user.
- Rotated streams are labelled by day (current file, `.1` the day before), not today/yesterday.
- Tree: welcome views, default `herodot.excludeDirs`, other devices (network mounts) are never scanned, Pull/Delete in the context menu.
- Default `herodot.excludeDirs` holds generic folders only; the extension shows sizes in KiB/MiB/GiB like the CLI.
- `sources.json`: hosts that differ only by `user@` and paths ending in `/` are rejected; the unreadable and oversized dry-run messages carry the same hint as the size limit.
- Clearer CLI errors: valid envs/streams on a typo, `-C` placement, invalid `--date`.

### Added
- Claude Code plugin (`.claude-plugin/`, `skills/herodot/`), README, SPEC, INSTALL, MIT license.

## 0.1.3
### Security
- Git calls ignore `core.fsmonitor` and hooks (`-c core.fsmonitor=false -c core.hooksPath=/dev/null`), so a repository config cannot run commands through `herodot pull`.

## 0.1.2
- Pull today from the tree, delete local copies, cancel stops rsync.
