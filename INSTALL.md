# Install herodot (instructions for an AI agent)

Follow the steps in order. Do not skip step 3. Ask the user before anything that leaves the clone directory (symlinks, shell configuration, editor or plugin installation): print the command and let the user run it.

1. Check the requirements and report the versions:

   ```bash
   node -v      # 16 or newer
   rsync --version   # rsync 3.4.0 or newer, or openrsync (macOS)
   ssh -V
   lnav -V      # optional, needed only for `herodot show` on timestamped logs
   ```

2. Clone the repository (skip if you are already inside it):

   ```bash
   git clone https://github.com/SKrjwsk/herodot.git
   cd herodot
   ```

3. Run the tests. They use a fake rsync and synthetic data, so they never contact a server:

   ```bash
   ./tests/run-tests.sh
   ```

   The output must contain `UNIT OK`, `SMOKE OK` and `EXTENSION OK`, and end with `EXTENSION OK`. If it does not, stop and show the user the output.

4. Tell the user how to put the CLI on their `PATH` and let them run it, for example:

   ```bash
   ln -s "$PWD/bin/herodot" ~/.local/bin/herodot
   ```

5. Optional, only if the user wants them. Print these commands for the user, do not run them. The VS Code extension, either the package that ships in the clone:

   ```bash
   code --install-extension skrjwsk.herodot-<version>.vsix
   ```

   or a package built from the clone:

   ```bash
   ./build.sh
   code --install-extension dist/skrjwsk.herodot-<version>.vsix
   ```

   In Claude Code (the user types these):

   ```
   /plugin marketplace add <path to this clone>
   /plugin install herodot@herodot
   ```

6. Do not create `.herodot/sources.json` for the user's servers and do not run `herodot pull` against real hosts until the user has written or approved `sources.json`. Log files can contain personal data: never copy their content into notes, tickets or commits.
