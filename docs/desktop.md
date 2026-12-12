# Loefo Desktop for Linux

Loefo Desktop connects Codex or Claude Code to applications in your existing Linux desktop session over local MCP stdio. The preview targets x86_64 Linux with X11. The archive includes Node.js, the Linux driver and the desktop skill. The browser extension and its Windows MCP host are separate installations.

## Install

New installations send [diagnostic counts](diagnostic-reports.md#control-diagnostic-reporting) to Loefo in the background. To install with reporting off, add `--no-reporting` after `codex` in the command below. Upgrades keep your previous setting.

1. Open a terminal in the graphical session you want to share. Check the session with `echo "$XDG_SESSION_TYPE $DISPLAY"`. This release supports X11. Install your distribution's accessibility service and X11 tools if they are missing. On Ubuntu 24.04 these include `at-spi2-core`, `libatk-adaptor`, `wmctrl`, `x11-utils` (for `xprop`), and `xdotool`. A window manager exposing EWMH window information and a working user D-Bus session are required.
2. Download `loefo-desktop-0.6.10-linux-x64.tar.gz`, `SHA256SUMS-linux` and `SHA256SUMS-linux.sig` into one directory. The checksum list is signed with the project's Ed25519 release key. [Download the preview](https://github.com/halatao/loefo/releases/tag/preview-v0.6.10) · [Release public key](../release-trust.json)
3. Verify the archive and install it for the client you use. This example uses the project's public key with OpenSSL 3.

```sh
cat > loefo-release.pub <<'PEM'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAtsLN5Ap+W1XHWVh+trE0XYW3t03JbU0+aAxIp1wg8MI=
-----END PUBLIC KEY-----
PEM
openssl pkeyutl -verify -pubin -inkey loefo-release.pub -rawin \
  -in SHA256SUMS-linux -sigfile SHA256SUMS-linux.sig &&
sha256sum --check SHA256SUMS-linux &&
tar -xzf loefo-desktop-0.6.10-linux-x64.tar.gz &&
./loefo-desktop-0.6.10-linux-x64/install.sh codex
```

Choose `claude`, `both` or `none` in place of `codex` as needed. The selected client CLI must be installed. The installer places a launcher at `~/.local/bin/loefo-desktop` and the selected client discovers the `loefo-desktop` skill. For a manually configured MCP client, choose stdio, set the command to the **absolute path** of that launcher and supply the single argument `mcp`. Restart the client from the same graphical session. For Codex, the installer registers the X11 and D-Bus environment variable names for forwarding at launch. Claude Code inherits them from its terminal.

## Allow and take over

```sh
~/.local/bin/loefo-desktop status
~/.local/bin/loefo-desktop allow
```

Open an editor and ask the agent to read the window title, enter a short sentence, save it and check the result. The agent can inspect named controls through AT-SPI. For a canvas or another graphical control it can request a window image or a crop and click coordinates from that image. One controller can use a session at a time.

| User command | Effect |
| --- | --- |
| `loefo-desktop pause` | Stops observation and input so you can take the keyboard or enter private information. |
| `loefo-desktop allow` | Grants access for this session. The agent needs a fresh observation after resuming. |
| `loefo-desktop revoke` | Withdraws the session grant and invalidates earlier observations. |
| `loefo-desktop revoke --all` | Stops access on every X11 session for this user, including from a terminal outside the desktop. |
| `loefo-desktop uninstall` | Removes owned client registrations, skills and program files. User documents remain available. |

The agent can pause its own access with `desktop_handoff`. Finish the private step, bring the intended application back into view and run `allow` to return control. An authorized client can send the window text and screenshots it receives to its configured model.

## Input receipts and click expectations

New installations send counts of predefined errors and possible extra reads by default. Run `~/.local/bin/loefo-desktop reporting disable` to stop delivery and discard queued reports. [Diagnostic reports and collector setup](diagnostic-reports.md)

Typing, keys, clicks and sequences return `completedSteps`, the number of input calls acknowledged by the driver. If the driver may have received a step without acknowledging it, `uncertainStep` identifies that step, starting at one. `postObservation` records whether the follow-up read succeeded (`observed`), failed (`unavailable`), or never started (`not_attempted`). A complete dispatch can open a different window. Inspect that window with a fresh observation and resume from the receipt. An acknowledgment establishes dispatch. Saving a document requires checking the actual file separately.

For multiline replacement, obtain the editable element index and send the new contents in one `desktop_type`. For an expected result after a click, attach an `expect` object to the ordinary window, observation and target arguments. For example:

```json
{"anyOf":[{"id":"detail","role":"heading","text":"Detail poptávky"},{"id":"login","role":"heading","text":"Vyžaduje přihlášení"}],"waitMs":1500}
```

Each alternative matches a literal accessible name, text or value in the focused target window. Matching ignores case and folds whitespace. Use `match: "contains"` to match a substring. The response includes the fresh accessibility observation and `expectation`: its status, matching IDs and evidence. A matched value can already be present before the click. Multiple observed alternatives produce `ambiguous`. An unmatched complete read returns `not_found`, a truncated read `incomplete`, and an unavailable read `unavailable`. Protected controls are excluded from matching. The default checks the first post-click read. A positive `waitMs` allows up to five reads with no additional click. After a coordinate click with `expect`, use the new tree for element actions or request a new screenshot for coordinates.

Elements can include a `parentIndex` referencing the same observation. When the accessibility tree supplies the AT-SPI `showing` state, expectations consider displayed elements and exclude descendants of hidden documents, including preloaded browser tabs.

## Browser and Desktop in one workflow

Use Loefo Browser for a connected Chrome or Edge tab and Loefo Desktop for native Linux windows. Before moving a value between them, the agent checks the source tab and destination window and re-reads the value after writing. The current Browser host runs on Windows. The Desktop package uses the Linux graphical session directly and starts no Chrome process.

## Implementation and verification

The MCP process keeps the pinned Rust driver 0.7.68 running for successive operations. The package builder checks SHA-256 for the driver, its license and the bundled Node runtime. The first observation or screenshot can select the already-focused window and return its identity in the same call. Accessibility observation returns a bounded tree. An action carries a window ID and the observation that identified its target. For a known sequence of keys and text in one window, `desktop_sequence` checks the target before each step and returns the resulting observation. A screenshot is an MCP image with dimensions for mapping preview coordinates back to the window. [Linux driver source](https://github.com/agent-sh/computer-use-linux/tree/v0.7.68) · [Desktop skill](../skills/loefo-desktop/SKILL.md)

Linux Desktop release checks install the packaged archive as an ordinary user in an isolated Ubuntu 24.04 X11 session. They use a real GTK application to test reading and saving Czech text, a large PNG, a click from a crop and a user handoff. [Integration test](../tests/desktop-integration/smoke.sh) · [Performance measurements](benchmarks/desktop-linux.md)
