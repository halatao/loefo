![Loefo — tools for agents to use your browser and desktop](assets/readme-banner.svg)

<p align="center">
  <a href="https://github.com/halatao/loefo/actions/workflows/ci.yml"><img src="https://github.com/halatao/loefo/actions/workflows/ci.yml/badge.svg" alt="Browser checks on Windows"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-b9e0cd?labelColor=101c19" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux-92afa1?labelColor=101c19" alt="Browser on Windows, Desktop on Linux">
  <img src="https://img.shields.io/badge/status-preview-e7b477?labelColor=101c19" alt="Status: preview">
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#choose-your-mode">Modes</a> ·
  <a href="#choose-who-decides">Models</a> ·
  <a href="#measured-results">Results</a> ·
  <a href="docs/technical-reference.md">Technical reference</a>
</p>

# Loefo

Loefo gives an agent tools to work in a browser or desktop session you already have. Install the module for the session you want to control. Your agent chooses the task and calls the tools through MCP.

| Module | Availability | What it controls |
| --- | --- | --- |
| **Loefo Browser** | Windows preview | A Chrome or Edge profile. An optional managed Chromium profile is also available. |
| **[Loefo Desktop](docs/desktop.md)** | Linux x86_64 preview, X11 | Applications in the existing desktop session. |

## Diagnostic reporting

Starting with 0.6.10, new Browser and Desktop installations send background counts of predefined errors and possible extra reads to Loefo's HTTPS collector. Reports exclude page text, keystrokes, screenshots, visited URLs and credentials. Upgrades keep your previous setting. [Report fields and retention](docs/diagnostic-reports.md#control-diagnostic-reporting)

| Platform | Install with reporting off | Turn it off later |
|---|---|---|
| Windows package | `.\loefo.exe install --channel preview --no-reporting` | `.\loefo.exe reporting disable` |
| Linux | `./install.sh codex --no-reporting` | `~/.local/bin/loefo-desktop reporting disable` |

For Windows source setup, add `-NoReporting` to the setup command. Use `reporting status` to check the destination or `reporting enable` to turn reporting back on.

## Loefo Desktop

Download the Linux x64 archive, extract it, and run `./install.sh codex` or `./install.sh claude`. From a terminal in the graphical session, run `~/.local/bin/loefo-desktop allow` and reconnect the client. The archive includes the runtime, driver and skill. [Desktop installation and controls](docs/desktop.md) · [Measured Linux performance](docs/benchmarks/desktop-linux.md)

## Loefo Browser

Loefo Browser is the new name for Tabora Browser. The extension reads pages and executes actions in your selected browser profile. A local host connects it to Codex or Claude through MCP and can store credentials in an optional encrypted vault. Existing installations can keep using the same profile and MCP tools. [Rename and compatibility](docs/browser-rename.md)

> [!NOTE]
> Windows preview. The extension UI is currently in Czech; MCP descriptions are in English. MIT licensed. Not yet published to the Chrome Web Store.

## What you can do

| Capability | What it covers |
| --- | --- |
| **Read pages** | Text, tables, forms, supported frames and shadow DOM, plus scoped document readers. |
| **Take action** | Click, type, select options and use supported native mouse/keyboard interactions. |
| **Organize work** | Named tab groups, multiple profiles and takeover of existing tabs when permitted. |
| **Attach files** | Import or stream files and attach them to a website within configured file roots. |
| **Work in the background** | Supported interactions without activating the tab or restoring its window. |
| **Use credentials** | Optional vault filling into the credential's exact HTTPS origin. |

Coverage depends on the page and operation. See the [capability matrix](docs/capability-matrix.md) and [contracts and limits](docs/capabilities.md).

## Get started

**Source installation:** Windows 10/11, Git and Node.js **22.13+**. No administrator rights required. Keep the checkout in a permanent directory.

**Standalone preview.** Windows x64 ZIP packages include their own runtime. Download the Windows x64 ZIP from [preview releases](https://github.com/halatao/loefo/releases). The package verifies signed release manifests with its embedded Ed25519 public key. If the ZIP predates Loefo and contains only `tabora.exe`, use that filename in the command below. See [packaged installation and updates](docs/distribution.md).

Download the Windows x64 ZIP, extract it and run this from the extracted folder to receive future preview updates automatically:

```powershell
.\loefo.exe install --channel preview --auto-update
```

In your Chrome/Edge profile, enable Developer mode and use **Load unpacked** once, selecting the installed `extension-unpacked` directory printed by setup. Updates verify signed releases and wait for idle tasks before replacing the host and unpacked extension. Reconnect your MCP client when requested; Chrome may require consent if permissions change. Without `--auto-update`, Loefo only notifies about updates. See [update behavior and existing installations](docs/distribution.md#automatic-preview-updates).

### Source installation for your existing Chrome or Edge profile

```powershell
git clone https://github.com/halatao/loefo.git loefo
cd loefo
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Client auto
```

Setup installs dependencies, builds the browser module and registers the local host with the available Codex or Claude Code CLI. Open `chrome://extensions` or `edge://extensions` in the intended profile, enable **Developer mode**, choose **Load unpacked** and select `dist/extension` from the checkout. Open the **Loefo Browser** side panel. A new profile starts in Safe mode with MCP enabled and the vault off. **Restart your MCP client** after registration.

Verify the connection:

```powershell
npm run doctor -- --require-profile
```

Model API keys are not required when the connected agent chooses actions through MCP.

<details>
<summary><strong>Use a dedicated managed Chromium profile</strong></summary>

From the checkout, run setup with the managed option:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Managed -Client auto
```

Setup downloads the matching Playwright Chromium build and opens a separate profile with the extension loaded. Restart your MCP client and run `npm run doctor -- --require-profile`.

</details>

<details>
<summary><strong>Headless setup, restricted sites and client selection</strong></summary>

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Managed -Client codex -Profile work -AllowOrigin https://example.com -Headless
```

Use `-Client claude`, `both` or `none` for explicit registration. `auto` registers available clients. `-AllowOrigin` restricts the managed copy to selected sites; the default extension requests HTTP(S), debugger and downloads access during installation.

[Full installation and permissions reference](docs/technical-reference.md#quick-start)

</details>

## Choose your mode

| Mode | Best for | What the agent can control |
| --- | --- | --- |
| **Safe** · default | A separate workspace per task | Its own new tabs in a named group, normally in an existing window. |
| **Risk / Takeover** | Continuing work in an open page | Existing permitted tabs, with one session owning a tab at a time. |
| **Read only** | Research and extraction | Readable content; Loefo rejects writes. |

Safe shares the profile's cookies and website logins; it is not incognito. Read only prevents Loefo writes, while the website's own JavaScript can still run. Changing modes invalidates prepared actions.

## Choose who decides

| Provider | Connection | Availability |
| --- | --- | --- |
| **Connected agent / MCP** · default | Your calling agent chooses the action | No extra decision-model call |
| **Codex SDK** | Existing local SDK login or optional API key | Supported |
| **Claude Agent SDK** | Existing local SDK login or optional API key | Supported |
| **TypeSafe / Jev** | `TYPESAFE_API_KEY`, `JEV_API_KEY` or optional vault key | Supported |
| **OpenAI Decisions API** | Reserved adapter | Unavailable pending a verified API contract |

Choose a provider and a model from its catalog — no free-text model IDs. Missing login or credentials appear inline. The first decision validates actual model access.

Agents can also [configure the decision model through MCP](docs/technical-reference.md#optional-vault-and-decision-providers). Model configuration is shared across profiles using the same host; active provider selection is per profile.

## Vault, when you need it

**Off by default.** Enable and explicitly unlock it in the panel.

MCP agents can [prepare, fill and confirm a password change](docs/password-changes.md) without receiving its value. Failed or uncertain changes keep the original credential active. The Loefo vault is separate from your agent application's credential vault.

- Save credentials **per profile**, or explicitly share them across profiles.
- Unlock each profile once per Windows sign-in. Idle time, closing the panel/browser, and host reconnects do not require unlocking again. Manual lock or disabling the vault clears remembered access; sign-out and reboot require a new unlock.
- Login uses a credential ID and the exact bound HTTPS origin. Passwords and provider keys are not returned through MCP or sent to decision models.

Storage uses AES-256-GCM with a Windows DPAPI-protected key. It is local to the Windows user, with no cloud sync or cross-machine recovery. Profile scoping is not a security boundary against arbitrary processes running as that same user.

## Measured results

The latest compatibility pilot used [The Internet](https://the-internet.herokuapp.com/) in **normal Chrome**, with nine valid goals covering tables, dropdowns, checkboxes, dynamic controls, element tracking and shadow DOM.

| Configuration | Completed | Mean end-to-end time |
| --- | ---: | ---: |
| Official extension + calling Codex agent | **9 / 9** | 15.07 s |
| Tabora + Jev 1.13.0 | **9 / 9** | **2.93 s** |
| Tabora + Codex SDK gpt-6-luna | **9 / 9** | **7.23 s** |

> [!IMPORTANT]
> **Tabora was faster in this run.** One development-exposed repetition, locally authored goals and scoring. Profile/cache equality and the official backend model are not attested. One upstream iframe editor remains excluded. This does not establish general speed superiority or production stability.

[Full comparison and timings](docs/benchmarks/chrome-comparison-2026-10-04.md) · [Recorded data](docs/benchmarks/chrome-comparison-2026-10-04.json) · [Methodology](docs/benchmarks/README.md)

The [original failed pilot](docs/benchmarks/internet-2026-10-04.md) remains available. This is **not an independent WebArena score**. A full WebArena-Verified comparison has [preparation notes and blockers](docs/benchmarks/webarena-full-run.md), but no completed score yet.

## How the pieces fit

```text
Your AI agent              Local host                 Browser extension
Codex / Claude / MCP  ──►  Profiles + routing     ──►  Read + execute + verify
                          Optional vault             Owned tabs and groups
                          Decision providers
```

Models choose bounded operations; the extension executes them against the observed document. Sessions own their tabs, prepared actions are single-use, and uncertain writes are not replayed automatically.

[Architecture](docs/architecture-delivery-2026-10-04.md) · [Background execution](docs/background-execution.md) · [Decision runtime](docs/decision-runtime.md)

## Everyday commands

```powershell
npm run browser -- start --profile work
npm run browser -- status --profile work
npm run browser -- stop --profile work
npm run doctor -- --require-profile
```

To update, stop managed profiles, run `git pull --ff-only` and rerun setup. Reload unpacked extensions in ordinary Chrome/Edge profiles. Keep the installed checkout at its original path.

Loefo checks for new versions during MCP use and gives your agent an update notice for the current chat. Ask it to run `browser_update_check` for the installed channel and safe next step. Standalone packages add verified prepare/apply/status tools; source checkouts retain the manual workflow. [Update instructions](docs/updates.md) · [Standalone distribution](docs/distribution.md) · [Background execution and diagnostics](docs/background-reliability.md) · [Validation and timings](docs/background-validation-2026-11-03.md).

[Data locations, removal and troubleshooting](docs/technical-reference.md#data-updates-and-removal)

## For developers

```powershell
npm ci
npm run check
```

Browser integration tests also require native-host registration and Playwright Chromium. See [development commands and test scope](docs/technical-reference.md#development-and-validation).

| Read next | Contents |
| --- | --- |
| [Technical reference](docs/technical-reference.md) | Setup, profiles, MCP flow, providers, updates and troubleshooting |
| [Capabilities](docs/capabilities.md) | API contracts and supported operations |
| [Capability matrix](docs/capability-matrix.md) | Coverage and remaining limits |
| [File attachments](docs/file-attachments.md) | Automatic imports, streams and uploads |
| [Benchmarks](docs/benchmarks/README.md) | Protocol, results and historical failures |

CAPTCHA/MFA and OS dialogs require handoff. Jev image support remains unverified; native WebMCP is experimental and opt-in. Check the capability documents before relying on a particular workflow.

---

[MIT licensed](LICENSE) · Built for local agents · Chrome, Edge and managed Chromium
