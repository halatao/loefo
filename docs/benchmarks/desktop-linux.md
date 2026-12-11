# Linux Desktop benchmark, 11 December 2026

The release candidate completed **3 of 4 tasks**, and Anthropic's reference completed **4 of 4**. Loefo used about half the image bytes at the median. On the visual click task both routes completed both runs in two tool calls. The Calc task exposed a wrong-cell write that the agent reported as successful.

## Release candidate

Both routes used the same hosted Claude Sonnet model, two tasks and two trials per task. The independent checks read the saved Calc workbook and recorded the actual pointer event on the GTK canvas. The candidate could observe the focused window in its first call. Its archive SHA-256 was `3af25a9b84c416f5036352cf78cb0b899045c2401967f8776556d383564f5d85`.

| Final matched trials | Loefo Desktop | Anthropic Computer Use |
| --- | ---: | ---: |
| Correct outcomes | 3/4 | 4/4 |
| Median time, with 160 s charged for a failure | 30.29 s | 23.91 s |
| p95 with the same penalty | 160.00 s | 53.71 s |
| Median image bytes per trial | 1,107,339 | 2,219,751 |
| Visual task, median time | 14.44 s | 14.87 s |

In the first Calc trial, the agent wrote `Alpine` to A3 and declared success after 20.63 s. The required cell B3 was empty. On its second attempt it saved the correct value in 45.96 s. The reference completed both Calc trials in 53.71 s and 30.56 s. These eight trials establish the observed results for the two fixtures. They are too few to establish an overall speed advantage. [Individual trials and tool calls](desktop-linux-results.json)

## Earlier candidate

Loefo Desktop 0.6.7 and the Anthropic reference both completed the Calc and visual tasks in each of two repeat runs. Across those repeats, median time to a correct result was **18.63 s for Loefo and 16.43 s for the reference**. Loefo sent less than half as many image bytes at the median. The reference was faster at the median in this small sample.

### Repeated tasks

Each trial launched a fresh Claude Code process, model conversation and MCP server against an already-running X11 session. The table shows both wall-clock measurements in run order. The independent oracles checked B3 in the saved ODS archive and checked the pointer event delivered to the green square.

| Task | Loefo Desktop | Anthropic reference | Verified outcomes |
| --- | ---: | ---: | --- |
| Save `Alpine` in B3 of a fresh LibreOffice Calc workbook | 28.05 s, 20.48 s | 18.98 s, 23.66 s | 2/2 per route |
| Click a green square in a GTK drawing area without an accessible node for the square | 16.77 s, 12.69 s | 13.78 s, 13.87 s | 2/2 per route |

| Four repeated tasks per route | Loefo Desktop | Anthropic reference |
| --- | ---: | ---: |
| Median / p95 time to a correct result | 18.63 / 28.05 s | 16.43 / 23.66 s |
| Median tool calls / model turns | 4 / 5 | 3 / 4 |
| Median decoded image bytes returned per task | 1,015,831 | 2,117,511 |
| Median entire MCP tool response bytes per task | 1,356,690 | 2,823,797 |

**First pair and failures.** The reference completed Calc in 21.63 s and the visual task in 14.36 s. Loefo completed the visual task in 13.17 s. A concurrent uninstall under the same test UID revoked consent before Loefo's first Calc action. The agent stopped after 9.52 s and the saved workbook still had an empty B3. Counting all six trials per route in this earlier cohort gives **5/6 for Loefo and 6/6 for the reference**. With the predeclared 160 s failure penalty, all-trial p50/p95 are 18.63/160.00 s and 16.67/23.66 s respectively. The repeated trials ran with an active grant. The release smoke test uses a dedicated test UID and checks for existing grants before uninstalling.

## What changed during implementation

The initial candidate took 43.73 and 43.24 s on Calc, used 12 tool calls in both, and returned an accessibility tree after a coordinate action. One trace showed a rejected attempt to combine the cell address and Return in a single literal string. The revised implementation validates control characters before dispatch, can send a short keyboard sequence with per-step focus and consent checks, and refreshes the same image region after image-based input. Both subsequent successful Calc repeats used five tool calls and six model turns. On the visual task, returning a fresh image increased Loefo's total image bytes from 892,536 to 1,785,072 per task.

A separate executor measurement held the document, target, 800-pixel preview and key constant. Each session took a screenshot before a click on the Calc name box and again before a Home keypress. One warm-up pair preceded three paired samples with alternating order. Median click latency was **3,065 ms initially and 406 ms after the revision**. Median key latency was **2,193 ms and 491 ms**. New MCP initialization including the Docker test transport took 233 ms and 254 ms at the median. These executor samples exclude model inference. The initial result carried a refreshed tree, and the revised result carried a fresh image.

## Conditions and evidence

- Ubuntu 24.04.5 LTS on x86_64, Xvfb 21.1.12 with a 1280 × 900 display, Openbox 3.6.1 and AT-SPI 2.52. LibreOffice Calc was 24.2.7.2. The applications, D-Bus, MCP servers and install ran under an ordinary Unix user. Xvfb is a virtual X11 display.
- Both routes used Claude Code 2.1.333 with hosted `claude-sonnet-4-6`, low effort, only the selected MCP server, a 160 s limit and a USD 0.80 cap. Each task had the same prompt, starting foreground app and independent oracle. The order of the routes alternated. Figure preparation and the external oracle ran outside the clock. The timer covered process launch through the client's final answer. The first pair is separated from repeats. No OS image or provider cache was flushed between trials.
- The reference was Anthropic's `ComputerTool20251124` at commit `e8af19b80b483eb805b54e1559a3498a32006535`, called through a thin stdio adapter for capture, click, type and key. Its native screenshot scaling, scrot, xdotool and post-action delay were unchanged. The Python Anthropic SDK in the reference environment was 2.20.0. [Reference implementation](https://github.com/anthropics/anthropic-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/computer-use-demo/computer_use_demo/tools/computer.py)
- The pinned Rust driver was `computer-use-linux` 0.7.68. The initial candidate archive had SHA-256 `bcbefd563cdc1f4db1d25f1f49bd26e2b892bc84cff281ee029f0909de2ee4a4`. The keyboard-sequence build had SHA-256 `fc696b01f1fa43c078415be2a5d994c8e25c1eadd41d21aa62a3e0590c6489ad`. [Driver release](https://github.com/agent-sh/computer-use-linux/releases/tag/v0.7.68)
- p95 uses the nearest rank, which is the maximum at this sample size. Network and model variance remain in the wall-clock results. One initial reference trial predates the model-turn counter and has a null value for that metric. Per-trial wire bytes measure MCP tool responses. [All 28 agent trials and the executor samples](desktop-linux-results.json)

## Client and installation acceptance

The release installer, local allow, handoff, revoke, stale-observation rejection and uninstall ran from an extracted archive on an unprivileged user account. The dedicated GTK fixture checked exact UTF-8 bytes after saving, a 1,240,888-byte MCP PNG, a click through a resized crop, and document retention after uninstall. [Release smoke test](../../tests/desktop-integration/README.md)

A separate run used a visible nested X.Org 1280 × 900 Xephyr/Openbox session displayed through WSLg on Ubuntu under UID 1000. The same revised archive passed the Czech file, 1,240,888-byte image, crop click, handoff, revoke and uninstall checks there. The native WSLg session reported that its Wayland session was unsupported.

The public archive had SHA-256 `31851ce22fe407eb83866801f49424267bd01229f6636dd68fe2e35ec93d9743`. Its Ed25519 checksum signature verified using the repository release key. An unpacked comparison with the final benchmark candidate found identical driver, runtime, MCP bundle, skill, installer and file modes. Only the line endings of the top-level license differed. The published archive passed the visible Xephyr test under UID 1000, including the focused-window read, 1,240,888-byte image and crop click. The UTF-8 test document survived uninstall. [Published 0.6.7 preview](https://github.com/halatao/loefo/releases/tag/preview-v0.6.7)

Using the installed Linux registrations, Codex CLI 0.174.0-alpha.17 connected to the active X11 session, saved Czech text in Mousepad, and received a 1,938,893-byte PNG. Claude Code 2.1.333 also obtained the active window list through its installed registration. Separate hosted acceptance runs required Codex and Claude to read a fixture-only marker, type a Czech response, save and reread it. Independent file checks confirmed 42 UTF-8 bytes for Codex and 37 for Claude. That Claude acceptance run used `claude-opus-5-5`. The performance cohort used Sonnet throughout.

## Repeating the agent comparison

Start with two equivalent synthetic X11 app states and active desktop permission. For each route create a stdio server description containing `command`, `args` and optional `env`. For Loefo, use the installed `loefo-desktop` command with `["mcp"]`. For the reference, use Python with `anthropic_baseline.py`, set `PYTHONPATH` to the pinned checkout's `computer-use-demo` directory and set `WIDTH`, `HEIGHT` and `DISPLAY` to the test display. Install the reference dependencies `scrot`, ImageMagick, `xdotool` and the Python Anthropic SDK.

Run the authenticated measurement explicitly. The harness limits the active client to the supplied server and emits tool names, response sizes and latencies. Put the task text in a file and reset the fixture before switching routes. The two prompts are included with the trial data. Verify the saved document or the widget's actual pointer event after the agent exits.

```sh
node tests/desktop-integration/measure.mjs run /path/to/stdio-server.json /path/to/prompt.txt
```
