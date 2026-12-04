1. **Install.** `pipx install tidyup && tidyup init`. Pass: on a fresh machine, init ends with OK and the first run lists the configured folders.
2. **Preview.** `tidyup init --plan` prints every file it would create or change and stops.
3. **Pick folders.** A checkbox list of the folders found under the home directory, none selected by default.
4. **Verify.** After writing, init reloads its own config and runs one dry sweep. A folder that fails is left out; the rest stay.
5. **Undo.** `tidyup init --undo` puts back every file it changed.
6. **Report a failure.** When a check fails, init shows a scrubbed diagnostic report and offers once to open an issue (`gh issue create` or a prefilled link). Nothing goes out until the user presses a key.
7. **Run twice.** A second init changes nothing and says so.
8. **Unattended.** `--yes --folders docs,downloads --json` asks nothing and exits non-zero on any failed check.
