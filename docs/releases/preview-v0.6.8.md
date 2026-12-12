Loefo can send background diagnostic counts from the Windows browser host and Linux Desktop. Reporting starts off. To enable it, run one command from your installation.

- On Windows, run `.\loefo.exe reporting enable`.
- On Linux, run `~/.local/bin/loefo-desktop reporting enable`.

Use `reporting status` to see the HTTPS destination or `reporting disable` to stop and discard queued reports. You do not need a GitHub account. Each report contains the component, release, predefined signal, count, schema version and a random identifier for retrying the batch. Screenshots, typed text, browsing destinations and credentials stay out of these reports. [Diagnostic reporting](https://github.com/halatao/loefo/blob/preview-v0.6.8/docs/diagnostic-reports.md)

Linux Desktop now reports how many input steps the driver acknowledged and whether it could read the result. A Save As dialog can change window focus after all keystrokes were sent. The receipt allows the agent to inspect that dialog and continue. [Desktop installation and input receipts](https://github.com/halatao/loefo/blob/preview-v0.6.8/docs/desktop.md)
