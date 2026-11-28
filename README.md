<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/logo-dark.svg">
  <img src="media/logo-light.svg" alt="herodot logo" width="72">
</picture>

# herodot

**Pull today's server logs to a local copy, then read them with lnav, VS Code or Claude Code.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node 16+](https://img.shields.io/badge/node-16%2B-339933.svg)](package.json)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

## Why

Something broke on production an hour ago. To see why, you ssh in, remember where the logs live, `tail`, `grep`, and paste the interesting lines into a chat with your agent. Next week you do it again, for a different project, with a different path.

herodot writes down once where each log lives (`.herodot/sources.json`) and fetches the file of the day with `rsync`. Everything after that works on a local file: open it in the editor, count the suspicious lines, filter by time with lnav, or let an agent read it without ever touching the server.

![herodot pull and check against a synthetic server](media/demo.svg)

## Install

You need `node` 16 or newer, `rsync` from rsync.samba.org 3.4.0 or newer, or the openrsync that ships with macOS, and `ssh` with access to your servers. `lnav` is optional (it powers `herodot show` for timestamped formats). Developed on macOS; the tests run against a fake rsync, not a real server. Expected to work on Linux; not tested on Windows.

```bash
git clone https://github.com/SKrjwsk/herodot.git
cd herodot
./tests/run-tests.sh   # prints UNIT OK, SMOKE OK, EXTENSION OK (ends with EXTENSION OK)
```

Put `bin/herodot` on your `PATH` (a symlink is enough), or call it by path.

Or paste this to your agent: *Read `INSTALL.md` in this repository and follow it. Stop and ask me before you change anything outside the clone. Do not skip the test run.*

The VS Code extension and the Claude Code plugin come from the same clone, see [VS Code extension](#vs-code-extension) and [Claude Code plugin](#claude-code-plugin).

## First use

Create the project marker in any folder, for example next to your project notes:

```bash
mkdir -p notes/.herodot
```

Describe one log in `notes/.herodot/sources.json`:

```json
{
  "streams": [
    {
      "env": "prod",
      "name": "app",
      "hosts": ["deploy@app.example.com"],
      "path": "/var/www/shop/shared/var/log/app_{date}.log",
      "format": "text",
      "description": "application log, one file per day"
    }
  ]
}
```

Then pull and check:

```bash
herodot -C notes list                  # the streams herodot knows
herodot -C notes pull prod             # today and yesterday into notes/.herodot/data/
herodot -C notes check prod            # suspicious lines per stream, from the local copy
```

`{date}` in the path stands for `YYYY-MM-DD`. A path without it is a file rotated at midnight: the current file is today, `.1` is yesterday.

## Everyday use cases

- **"What broke an hour ago?"** `herodot pull prod --days 0` (today only), then `herodot show prod --since 1h`. For timestamped formats the entries of the last hour land in one file under `.herodot/data/prod/`, filtered with lnav; `text` files have no timestamps and are included whole when they changed in that window.
- **Morning check of a release.** `herodot check prod` counts lines with `error`, `fail`, `exception`, `fatal` or `critical` per stream and writes them to `check_<day>/`. Counters like `0 failed` do not count.
- **A teammate's report from last Tuesday.** `herodot pull prod --date 2026-11-17 --stream 'app-*'` fetches that one day for matching streams only.
- **Let the agent read the logs, not the server.** The Claude Code plugin teaches an agent to pull, check and read the local copy. It never needs shell access to the server, only the herodot command you installed.

## How it works

![How herodot works](media/how-it-works.svg)

- **One folder marker.** A folder that contains `.herodot/sources.json` is a herodot project. The CLI, the extension and the plugin all find it the same way; pass `-C <dir>` or let herodot walk up from the current folder like git does.
- **Validation before anything runs.** `sources.json` is edited by humans and by agents. Every host, path, name and format is matched against a strict pattern, so nothing in the file can become an rsync option or escape the log directory.
- **A budget before the transfer.** `pull` first runs rsync with `--dry-run`. More than 20 files for one stream or 1 GiB in total stops the pull and tells the agent to ask you. `--allow-large` lifts the limit when you decide so.
- **Data stays out of git.** `.herodot/.gitignore` with `data/` is written before the first byte arrives. Inside a git repository, `pull` refuses to write when `git check-ignore` does not confirm that `.herodot/data` is ignored.
- **Per-host copies.** Files land in `.herodot/data/<env>/<host>/<stream>/` with the names they have on the server. Several hosts per stream are kept apart.

More detail: [SPEC.md](SPEC.md).

## VS Code extension

The extension shows a tree: folder with `.herodot`, environment, stream, day. Click a day to open the local file; with several hosts the day expands into hosts. The **Pull** button next to a folder, environment or stream fetches today's logs for that scope; a click on a day never touches the network. The trash icon deletes a local copy after confirmation.

In an untrusted workspace (Restricted Mode) Pull is disabled: the hosts in `sources.json` come from the workspace, and ssh would connect to them with your keys. The tree and the local copies stay available.

Install the package that ships in the clone:

```bash
code --install-extension skrjwsk.herodot-<version>.vsix
```

Or build it yourself, no `vsce` needed:

```bash
./build.sh
code --install-extension dist/skrjwsk.herodot-<version>.vsix
```

Settings: `herodot.maxDepth`, `herodot.excludeDirs`, `herodot.nodePath` (set it when VS Code does not see `node`), `herodot.pullTimeoutSeconds`.

## Claude Code plugin

The repository is a Claude Code plugin with one skill, `herodot`. From a clone:

```
/plugin marketplace add <path to the clone>
/plugin install herodot@herodot
```

The skill tells the agent how to call the CLI (`herodot -C <dir> ...`), when `pull`, `check` and `show` are the right step, and that log data is personal data that does not belong in notes or tickets. The agent runs the executable you installed; the plugin itself installs nothing.

## Limitations

- Developed on macOS. The tests use a fake rsync that reproduces a recorded openrsync 2.6.9 output shape; real servers and other rsync versions are not part of the test suite.
- `check` on a `text` stream without `{date}` in its path finds no lines.
- The VS Code extension is not tested on Windows. The CLI relies on `rsync` and `ssh` in `PATH`.
- The server is trusted. CVE-2022-29154 and CVE-2024-12087 (a malicious server writes files the client did not ask for, or outside the target directory) concern rsync releases older than 3.4.0; openrsync is a separate implementation. Beyond that, a compromised server is outside the threat model.
- Rotated files: only the current file and `.1` are fetched; older rotations (`.2.gz` and further) are not.
- `pull` fetches whole files, it does not cut one day out of a rotated file.
- Two pulls of the same project at the same time are not coordinated; the second one may rewrite files the first is reading.
- `check` is a heuristic over keywords, not a parser; `show` needs lnav for timestamped formats.
- The extension has no log viewer: it opens files in the editor, large files included.

## License

MIT, see [LICENSE](LICENSE).
