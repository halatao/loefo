New Windows Browser and Linux Desktop installations now send background counts of predefined errors and possible extra reads to Loefo's HTTPS collector. Upgrades keep your existing setting, including an off setting or custom endpoint.

To opt out during setup, add `--no-reporting` to `loefo.exe install` or `./install.sh codex`. Windows source setup accepts `-NoReporting`.

To turn reporting off after installation and discard queued reports, run the command for your platform.

- Windows — `.\loefo.exe reporting disable`
- Linux — `~/.local/bin/loefo-desktop reporting disable`

Use `reporting status` to check the destination and `reporting enable` to turn reporting back on. Reports exclude screenshots, typed text, visited URLs and credentials. [Report fields and retention](https://github.com/halatao/loefo/blob/preview-v0.6.10/docs/diagnostic-reports.md#control-diagnostic-reporting)
