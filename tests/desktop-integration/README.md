# Desktop release smoke test

Run this test from the repository root as a dedicated, unprivileged Linux test user. Uninstall revokes all desktop grants for that Unix user. It exercises the Linux x64 release archive through its installer and public stdio MCP interface. It starts a private X11 display, a session D-Bus, an Openbox window manager and two GTK fixtures in a temporary home. The runner needs Node.js 22 or newer and these Ubuntu 24.04 packages.

```sh
sudo apt-get install xvfb xauth openbox dbus-x11 at-spi2-core libglib2.0-bin \
  gsettings-desktop-schemas dconf-service wmctrl xdotool x11-utils gir1.2-gtk-3.0 \
  python3-gi python3-gi-cairo
bash tests/desktop-integration/smoke.sh release/loefo-desktop-0.6.10-linux-x64.tar.gz
```

The test writes a Czech sentence through AT-SPI and checks the saved UTF-8 bytes. It also checks a PNG larger than 256 KiB, a coordinate click on a resized crop, stale observation rejection, permission handoff, revocation and uninstall. Both fixtures are local. Running the test requires no browser, MCP client account or model provider.

## Mousepad save acceptance

Run from the Loefo repository after installing its Node dependencies. Docker must have the companion Linux image `worker-desktop:0.2.0` locally.

```sh
npm run build:desktop
node tests/desktop-integration/mousepad-save.mjs
```

The runner starts an offline disposable X11 session, copies the current Desktop bundle into it, and exercises the public MCP interface. In each of 20 trials a new Mousepad process opens a file containing a placeholder. One observed-element write replaces it with a Czech multiline offer. A five-step sequence appends its final line and opens the Save As dialog. After observing the dialog, the runner sets the filename and confirms the save with a two-step sequence. Every input must return a positive dispatch receipt with its acknowledged count and observation status. Only read operations are polled. The saved file must match the expected UTF-8 bytes, including the final LF.

The command prints the path to `results.json`. Its sibling `files/` contains the bytes read from the actual saved documents. The report retains acknowledged counts, observation status, window titles, timing, expected and actual SHA-256, and the tested image, bundle and script hashes. Specify a new directory with `--out`; `--runs 1` is a quick check.

## Click and read the expected result in Firefox

With the same local image and Desktop bundle, run this from the Loefo repository:

```sh
node tests/desktop-integration/click-expectation.mjs
```

In an offline Firefox window, a button opens a lead detail, a login prompt, both headings, or neither. One button reveals the detail after a delay. The test checks the evidence returned by `desktop_click`, compares it with a separate `desktop_observe`, and checks the number of trusted clicks recorded by the page. It writes the durations and actual matches to a fresh `reports/click-expect-*/result.json`. Pass a new directory as the first argument to choose where to save the report.

## Silent diagnostic delivery

Run `node tests/desktop-integration/silent-reporting.mjs` with the same Docker image. The test starts an isolated Linux session and a SQLite collector on its loopback interface. It enables reporting while MCP is running, induces a driver error, performs a key press and a repeat observation, then disables reporting and checks the counts again.

On Windows, run `npm run build` followed by `node --import tsx tests/silent-browser-reporting.mjs`. An isolated native host and a real MCP client exercise a simulated extension timeout. A test relay interrupts the first acknowledgement after the collector has committed the report. The retry must yield exactly one recorded occurrence. [Reporting setup](../../docs/diagnostic-reports.md)
