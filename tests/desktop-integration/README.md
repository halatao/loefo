# Desktop release smoke test

Run this test from the repository root as a dedicated, unprivileged Linux test user. Uninstall revokes all desktop grants for that Unix user. It exercises the Linux x64 release archive through its installer and public stdio MCP interface. It starts a private X11 display, a session D-Bus, an Openbox window manager and two GTK fixtures in a temporary home. The runner needs Node.js 22 or newer and these Ubuntu 24.04 packages.

```sh
sudo apt-get install xvfb xauth openbox dbus-x11 at-spi2-core libglib2.0-bin \
  gsettings-desktop-schemas dconf-service wmctrl xdotool x11-utils gir1.2-gtk-3.0 \
  python3-gi python3-gi-cairo
bash tests/desktop-integration/smoke.sh release/loefo-desktop-0.6.7-linux-x64.tar.gz
```

The test writes a Czech sentence through AT-SPI and checks the saved UTF-8 bytes. It also checks a PNG larger than 256 KiB, a coordinate click on a resized crop, stale observation rejection, permission handoff, revocation and uninstall. Both fixtures are local. Running the test requires no browser, MCP client account or model provider.
