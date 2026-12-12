# Standalone installation and release operations

Loefo Browser ships a Windows x64 package with its own Node runtime and native/MCP launcher. It supports signed updates and recovery. You can also install from a source checkout.

**Distribution status:** Windows preview. `release-trust.json` contains the public Ed25519 release root; its private key is held in the GitHub `release` environment, outside the repository. Preview releases distribute signed ZIP manifests. Stable releases additionally require an Authenticode-signed EXE installer. Chrome Web Store publishing is a separate publisher gate.

See the [Windows validation report](distribution-validation-2026-11-04.md) for the tested build, exact artifacts and remaining release gates.

Stable is the default update channel. `loefo.exe install --channel preview` explicitly opts into signed preview releases as well as newer stable releases. Switching back selects stable-only updates and never downgrades the installed version. Channel-specific advisory caches stay separate.

## Install a prepared ZIP

On a new installation, Loefo sends counts of predefined errors and possible extra reads to the publisher's HTTPS collector in the background. Add `--no-reporting` to the command below to opt out. After installation, run `.\loefo.exe reporting disable` in the installed directory to stop reporting and discard pending batches. Updates retain your preference and any custom endpoint. [Report contents](diagnostic-reports.md#control-diagnostic-reporting)

Extract the complete Windows x64 ZIP into a temporary folder, then run:

```powershell
.\loefo.exe install --channel preview --auto-update
```

Packages predating the rename contain `tabora.exe`. Run that executable with the same arguments. In the 0.6.6 bridge the ZIP filenames also retain the previous prefix for installed updaters. Version 0.6.7 switches release filenames to `loefo-*`. [Rename and compatibility](browser-rename.md)

Git, npm and a system Node installation are not needed. This command explicitly opts into signed preview updates and automatic installation between tasks. Use `--channel stable` for stable-only releases; preview releases are not published as GitHub's stable latest release. Omitting `--auto-update` selects notifications only. Effective remote availability also requires a configured public release key. SDK authentication is separate; MCP browser control needs no paid model call.

Advanced installation flags keep everyday UI unchanged: `--notify-only` permits checks without automatic installation, and `--no-updates` disables new remote checks/prepares and remote apply for the shared host. Explicit offline installer upgrades remain possible. Re-running the installed `install` command with one of these flags changes that policy without resetting profile settings.

After a matching Store item exists, a fresh host installation can use `--extension-channel store`; the updater then leaves extension code to Chrome. The default remains unpacked. Changing an existing installation between these distributions is refused with a migration requirement; it never silently changes extension identity or discards storage.

For ordinary Chrome/Edge, enable Developer mode and use Load unpacked once with the printed `extension-unpacked` directory in the intended profile. Chrome controls installation and new-permission consent. Reconnect the MCP client, then verify the actual browser connection:

```powershell
& "$env:LOCALAPPDATA\Programs\Loefo\loefo.exe" doctor --require-profile
```

The EXE installer uses the same payload and per-user registration. Its definition is `installer/loefo.iss`; compiling it requires Inno Setup and stable publication requires an Authenticode certificate. ZIP-only preview publication skips the compiler entirely and signs its exact release manifest using Ed25519. No self-signed Windows certificate is substituted for a publisher certificate.

### Automatic preview updates

For an existing standalone installation, enable preview updates without resetting browser-profile or vault settings:

```powershell
& "$env:LOCALAPPDATA\Programs\Loefo\loefo.exe" install --channel preview --auto-update
```

This changes update policy; it is not proof that a newer version has already been installed. While the broker is running, automatic checks start after 30 seconds and repeat every six hours. The updater verifies signed metadata, artifact hashes and the packaged file inventory, stages the release and waits for maintenance readiness before activation. The unpacked extension reloads through its existing maintenance connection; Store-managed extension code is updated by Chrome instead.

An existing MCP process still needs to reconnect to load the new server version. Missing browser connections, changed permissions or unsupported older maintenance components can require user action. Inspect update status and run `doctor --require-profile` after reconnect; do not equate `scheduled` or downloaded files with a completed update. Automatic updates do not run while the broker is stopped.

Managed Chromium is an optional download:

```powershell
& "$env:LOCALAPPDATA\Programs\Loefo\loefo.exe" browser install
& "$env:LOCALAPPDATA\Programs\Loefo\loefo.exe" browser start --profile work --headless
```

The packaged Playwright runtime selects its matching browser revision. Updating a running managed profile restarts only that owned instance and preserves its origins, profile UUID, MCP revocation and vault setting. Its helper must confirm the expected profile identity before it can be stopped. Ordinary Chrome windows and private tabs are not restarted or activated.

## Migrate an existing source installation

Finish active work and inspect any uncertain writes. From the extracted new package:

```powershell
.\loefo.exe install --migrate-from 'C:\permanent\tabora-browser'
```

Migration reads the source installation's physical state-directory binding. It preserves the checkout and its local changes; it does not run Git reset/pull, move browser profiles, import cookies or unlock the vault. Native registration replacement is allowed only for that exact source checkout. Codex migration preserves the reviewed Loefo environment/file-root configuration and restores the old MCP entry if replacement fails.

Other registrations are conflicts, not overwrite candidates. Existing Claude entries require exact identity/scope recognition for repair/removal; automatic source-to-Claude migration remains a manual configuration-review step. A missing client CLI is skipped, so the host can be installed before the agent client.

For a client without a usable registration CLI, `loefo.exe mcp-config` prints a minimal configuration for the stable launcher. Merge that single server through the client's supported settings; do not overwrite unrelated configuration or add broad file roots.

Point Chrome's unpacked installation at the new stable directory without deleting the existing extension's storage. Verify that its extension ID and profile UUID are unchanged before resuming. A Store item with a different ID requires a separately verified migration; this implementation refuses that identity change. Store publishing has not been configured.

Older extensions, native bridges and shared brokers need one bootstrap update/reconnect before they support the new maintenance protocol. The updater reports `extension_update_required`, `native_host_restart_required` or `broker_update_required`; it does not force a partial live upgrade. Keep existing ordinary tabs open.

## Installed layout

```text
%LOCALAPPDATA%/Programs/Loefo/
  loefo.exe
  installation.json
  native-host.json
  versions/<version>-<build-prefix>/
  extension-unpacked/
```

An existing package installation updates in its original folder, typically `%LOCALAPPDATA%\Programs\TaboraBrowser`. There, existing registrations can keep calling `tabora.exe`. Use the `loefo.exe` in that same folder for new commands after the upgrade. If the registration needs repair, run that launcher's `repair` command.

The existing physical state directory stays separate, including explicit state overrides and MSIX alias resolution. A new installation refuses to put its data inside its program directory. Broker routing and the DPAPI-protected routing token remain local; there is no new HTTP update server.

Each version contains its own runtime, production dependencies, SDK packages, OCR data, PDF/native modules, scripts, licenses and file inventory. Program rollback changes the active version pointer and unpacked files, not an old copy of the vault. The same Windows user and existing vault/profile scopes continue to apply.

## Agent update flow

1. `browser_update_check` returns the advisory version result, installation kind, policy and whether trusted remote packages are available. A source checkout never silently updates itself.
2. `browser_update_prepare` verifies signed stable metadata, downloads the exact payload and checks its archive and file inventory. It returns an update ID and maintenance ticket while the download continues.
3. Poll `browser_update_status` until `staged`. Apply with that exact ID and ticket through `browser_update_apply`.
4. The separate updater waits for active requests/runs, seals extension admission, activates the version and coordinates reconnect. Its journal survives the requesting MCP process.
5. Read status after reconnect. `scheduled` is not completion. An old MCP process reports `mcp_restart_required`; a current one still requires an actually connected, compatible extension before reporting `completed`.

`profile_connection_required` means host/files are installed but browser verification is pending. Chrome may be closed or require consent; the updater does not invent a specific cause from a missing connection. `recovery_required` means repair is necessary. Opaque tickets are not arbitrary shell commands, file paths or remote URLs.

All update tools require the existing authenticated local MCP connection. Page/model content cannot select an executable URL. A maintenance ticket binds apply to a prepared job for the same installation. Profile disablement, ordinary task ownership and exact document/origin checks continue to apply to browser actions.

Pending plans are invalidated across reload. Unknown write outcomes are recorded as bounded session metadata in extension storage and the update journal; no action or run is automatically replayed. An agent must inspect the business result before repeating such a write.

CLI equivalents:

```powershell
loefo.exe update check
loefo.exe update prepare
loefo.exe update status UPDATE_ID
loefo.exe update apply UPDATE_ID TICKET_FROM_PREPARE
```

Installing a newer prepared ZIP/EXE over an owned package schedules the same updater through a local-installer job. It does not treat unsigned remote metadata as authorization. Reinstalling the exact same payload repairs owned registrations and can restore damaged program files while the installation is idle. Unknown extension permissions are a review requirement, not a reason to restore broader defaults.

## Recovery and removal

Run `loefo.exe repair` for owned registration repair and interrupted-update recovery. Recovery checks that the recorded updater PID is no longer running; it never kills other Node/Chrome processes or deletes an ambiguous lock. It drains the broker before restoring program files, then verifies the host again. If the active runtime itself is missing, run the fresh extracted package's `install --root ORIGINAL_INSTALL_DIRECTORY` instead.

Current and previous program versions are retained. Older versions with live processes are deferred; cleanup does not delete files underneath a running older MCP process. Terminal jobs retain their journals while large staged payloads are removed. Program cleanup validates ownership, absolute containment and reparse-free trees before recursive removal.

`loefo.exe uninstall` unregisters only entries that still belong to this installation and retains user data. For ZIP installations, delete the verified program folder after its processes have stopped. The EXE uninstaller validates its owned layout before removing program files; it leaves the separate data directory intact. Foreign registrations are not removed.

## Publisher setup

The release workflow runs on a version tag or manual dispatch. Stable tags are `v<package.json version>`; preview tags are `preview-v<package.json version>` and become GitHub prereleases, never the stable latest release. Chrome requires numeric versions, so each published preview and its later stable successor use increasing numeric package versions; do not republish the same numeric version to promote it. Manual dispatch can build either channel without publishing. Tagged publication requires:

| Configuration | Where | Purpose |
| --- | --- | --- |
| `LOEFO_RELEASE_TRUST` | Protected `release` environment variable | JSON `{ "schema": 1, "keys": [{ "publicKey": "PEM PUBLIC KEY" }] }`; public Ed25519 roots embedded in the payload |
| `LOEFO_RELEASE_PRIVATE_KEY` | Protected environment secret | Corresponding Ed25519 signing key; never committed or included in the payload |
| `LOEFO_AUTHENTICODE_PFX` | Protected environment secret | Required for stable: base64 publisher certificate/private-key bundle for the Windows installer |
| `LOEFO_AUTHENTICODE_PASSWORD` | Protected environment secret | Required for stable: certificate password |

During the rename, the workflow falls back to the corresponding `TABORA_*` environment variable or secret when the `LOEFO_*` value is absent. Continue using the same Ed25519 root and monotonic release sequence. Metadata has a 90-day validity period, OS/architecture, protocol and minimum-updater constraints. Plan renewed signed releases before expiry. An expired check does not stop an already installed Loefo. Root rotation ships a nonempty trusted replacement set inside a payload verified by the previous root.

Artifacts: standalone ZIP, extension ZIP, SBOM inventory, checksums, exact-byte `release-manifest.json` and detached Ed25519 signature. Stable also includes the signed installer; ZIP-only previews omit it. Initial trust comes from the distribution chosen by the user; checksums alone are not publisher authentication. Release data from `main/package.json` remains advisory only.

The publisher requires passing browser CI for the exact release tag, then uploads a draft, downloads every asset back and compares bytes before publishing the complete set. Failed uploads remain drafts. Store distribution is a separate publisher operation: Chrome updates Store-managed extension code; the host updater never rewrites a Store directory. Supported protocol compatibility, rather than an exact fingerprint, permits asynchronous Store/host rollout.

## Build and verify

### Chrome Web Store channel

The registered Store identity is `ghkhjhmanloapainmhnnpkbopllcfomg`; the unpacked identity remains `kenmodennegnggpghfmlpbbdfomadfdc`. The Store item is still a draft. Do not direct end users to install it until it is published.

For a new installation, `loefo.exe install --extension-channel store` registers the exact Store origin and the retained unpacked origin. The optional Store task in the EXE installer is available only for a new installation. Existing installations retain their selected channel during upgrades.

To migrate an existing installation, first upgrade the host to 0.6.3 or later. Finish active tasks, temporarily disable connected Loefo extensions and close their MCP clients. Ordinary browser tabs may remain open. Run:

```powershell
& "$env:LOCALAPPDATA\Programs\Loefo\loefo.exe" extension-channel store
```

Install the published Store item using Chrome's normal consent flow, reconnect MCP and run `loefo.exe doctor --require-profile`. The doctor requires a connected profile from the selected channel, so an old unpacked profile cannot falsely verify a Store installation. `extension-channel unpacked` reverses the choice. The switch takes the updater lock, refuses busy installations and restores the previous configuration on a registration failure; use `loefo.exe repair` after an interrupted switch.

The canonical `installation.json.extensionId` remains the unpacked payload identity for compatibility with existing signed update manifests. `installKind` chooses the primary channel; CLI/doctor results report its actual extension ID. The native host accepts only the catalog's exact origins, with Store access enabled explicitly by the Store channel. Provenance comes from Chrome's native origin argument rather than the extension's own profile claims. Store profiles require compatible contracts; unpacked and managed profiles still require the matching build fingerprint.

The host data directory, encrypted vault, stable MCP command and existing unpacked directory are retained. Retained unpacked files continue to receive host-package updates. Chrome manages Store extension files itself. A Store installation starts a new extension-storage profile in Safe mode, with the vault off; browser preferences, sessions, site permissions and per-profile vault grants are not copied across identities. Shared vault entries stay in the host, and old profile-scoped entries remain intact under their original profile. Do not rewrite browser profile files or silently broaden credential scopes to transfer them.

`npm run package` produces a `*-chrome-store.zip` alongside the unpacked extension ZIP. Only `manifest.key` is omitted. Both ZIPs are checksummed and included in the signed release manifest using the existing `extension` artifact kind so 0.6.2 updaters can still read the manifest. Build validates both public keys against `extension-identities.json`. CI exports the actual panel's Store screenshots and 128-pixel icon as the `chrome-store-assets` artifact using an isolated synthetic profile; the exporter refuses a packaged or foreign registered host.

### Package checks

```powershell
npm ci
npm run check
npm run package
npm run test:package -- release/payload
npm run test:package-update -- release/payload
```

`test:package` extracts the actual ZIP, installs into an isolated Unicode path, removes system Node/Git from the child's PATH, exercises real interactive MCP and binary native messaging, imports packaged SDK/OCR/PDF/native dependencies and rejects inventory tampering. It does not change the user's native registry or MCP configuration. This is PATH isolation on the test Windows host, not proof of every clean Windows image.

`test:package-update` uses an isolated synthetic next-release identity to exercise real staging, pointer/file activation, broker generation change and post-update host verification. It does not call a paid model or publish a release. Browser verification stays explicitly pending when no profile is connected.

After source native-host registration and `playwright install chromium`, run `npm run test:update-browser`. It enables Developer mode through the isolated profile's extensions UI, exercises maintenance and native-triggered reload, preserves UUID/vault-off, and proves a pending click is not replayed. Chrome disables a command-line-loaded extension on reload when Developer mode is off (`unsupportedDeveloperExtension`); the test does not edit profile preference files or bypass policy. Managed updates use their owned process restart instead.

Public Store identity migration, code-signing credentials, actual Store acceptance and a complete clean-Windows installer/release rollout remain publisher validation gates. Do not describe the local preview as a published or fully field-validated distribution.

Source browser integration tests require the native host registration for that same checkout. They refuse a packaged or foreign native launcher before starting a browser: packaged launchers intentionally bind their own state directory, so a test's `LOEFO_STATE_DIR` cannot isolate them. Use CI or a separate Windows test account with source registration. Do not replace a working user's host registration merely to run tests.
