---
name: loefo-desktop
description: Use Loefo Desktop MCP to read and operate applications in a user's authorized Linux X11 session, including editors, spreadsheets and controls that require clicking an image.
---

An observation checks permission automatically. Use `desktop_status` when diagnosing access. If permission is paused or revoked, let the user enable access with `loefo-desktop allow` in the intended desktop session. The user can pause or revoke access from a terminal while an agent is connected.

For the foreground app, call `desktop_observe` or `desktop_screenshot` directly and check the returned title and application. Use `desktop_windows` when you need to locate a different window. Observe the chosen window before acting. Prefer the accessibility tree when the target has a role, label or editable value. Pass the current window and observation IDs when writing. Check the returned state for the requested result. If a timeout, focus change or stale observation leaves the result uncertain, read the window again before deciding whether another action is needed.

When the next key and text steps are already known and stay in one window, use `desktop_sequence` with that observation. Supply Return or Tab as key steps. Read the result before continuing.

For a control visible only in an image, request a window screenshot or a crop. Use coordinates from that returned image with its own observation ID. Actions on an image can return the updated region directly. To let the user enter a password or handle a private dialog, call `desktop_handoff` before the private step and wait for the user to resume. After resuming, observe the target again.

If Loefo Browser is also available on the target machine, use `browser_*` for a connected web page and `desktop_*` for native applications or system dialogs. Before switching, match the visible window, profile and tab to the user's target. If either target cannot be identified, ask which window to use.
