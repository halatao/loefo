# Browser rename and upgrade

Loefo is the framework name. **Loefo Browser** is the existing browser module, formerly **Tabora Browser**. The Linux module is called **Loefo Desktop**. Browser tool names such as `browser_state`, their arguments and their results continue to work with existing callers.

## What users need to do

- **Existing Windows package.** Finish any active work, install the signed update and reconnect the MCP client. Keep the existing unpacked extension, profile and data directory. Use the launcher in the original installation folder, then run `doctor --require-profile` to verify the connection. The `tabora.exe` alias supports existing launch commands.
- **Existing source checkout.** Keep the checkout at its original path and follow the [source update procedure](updates.md#updating-an-existing-installation). Existing Chrome/Edge unpacked profiles can reload the same extension. Verify the selected profile ID and the existing vault setting.
- **New installation.** Follow the [Browser setup](../README.md#get-started). New package installations use `%LOCALAPPDATA%\Programs\Loefo` and a fresh default data directory of `%LOCALAPPDATA%\Loefo`. An existing state binding or a legacy data directory is reused. An explicit `LOEFO_STATE_DIR` takes precedence.
- **MCP clients.** A fresh setup registers the Browser server under `loefo`. Existing `tabora-browser` registrations can still call the original launcher. Keep one registration for the same host in each client. Review the server's environment and allowed file roots before replacing an entry.


## When an older Windows installation misses the bridge

If the original updater cannot reach the renamed repository, use the public release key already present in the installed copy. Finish active browser tasks. If you narrowed permissions in `extension-unpacked/manifest.json`, temporarily disable that extension in Chrome before updating from 0.6.4 and re-enable it after the installation reports success. The old updater reloads extension files before its health check.

The commands below stage the signed **0.6.7 preview** using the original installation's Node. Choose the root containing your existing `installation.json`. To stage a later release, set `$releasePage` to that exact published Loefo release page. For a stable release, omit `--allow-preview`. On a stable-only installation this option authorizes the selected preview once. The existing update policy and channel are retained.

```powershell
$existingRoot = Join-Path $env:LOCALAPPDATA 'Programs/TaboraBrowser'
$config = Get-Content -Raw (Join-Path $existingRoot 'installation.json') | ConvertFrom-Json
$oldNode = Join-Path $existingRoot ("versions/" + $config.current + "/runtime/node.exe")
$staging = Join-Path $env:TEMP ("loefo-update-" + [guid]::NewGuid())
$helper = "$staging.mjs"
$releasePage = 'https://github.com/halatao/loefo/releases/tag/preview-v0.6.7'
Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/halatao/loefo/preview-v0.6.6/scripts/distribution/manual-upgrade.mjs' -OutFile $helper
if ((Get-FileHash -Algorithm SHA256 $helper).Hash -ne 'A268B076C72A0E7BF3EBBC7B48AC8AA736E4892C156E01BB563DB8AC6DAA4487') { throw 'Upgrade helper hash mismatch' }
$staged = & $oldNode $helper $existingRoot $releasePage $staging --allow-preview
if ($LASTEXITCODE) { throw 'Release verification failed' }
$verified = $staged | ConvertFrom-Json
$result = & (Join-Path $verified.payload 'loefo.exe') install --root $existingRoot
if ($LASTEXITCODE) { throw 'Upgrade could not be scheduled' }
$update = $result | ConvertFrom-Json
& (Join-Path $existingRoot 'tabora.exe') update status $update.updateId
```

Repeat the status command until it reports `mcp_restart_required`. If it reports `rolled_back` or `recovery_required`, follow the returned instructions. Re-enable the extension, reconnect the MCP client and run `doctor --require-profile` from the existing launcher. Keep the staging directory until the update and health check finish.

## Verified Windows upgrade

The original published 0.6.4 updater downloaded and verified the signed 0.6.6 preview before the repository rename. The isolated Windows installation retained its profile ID, custom host permissions, update settings and data directory. Both launcher names reached the upgraded MCP host. The original DPAPI-protected vault reopened and returned the synthetic credential bound to the fixture origin. A separate forced failure after version activation restored the previous program, scoped extension and MCP connection. [Signed bridge release](https://github.com/halatao/loefo/releases/tag/preview-v0.6.6) · [Windows release checks](https://github.com/halatao/loefo/actions/runs/48829698980)

The signed public 0.6.7 preview was then tested through both upgrade paths. The 0.6.6 bridge verified release sequence 7 and updated the same installation. Its previous version, profile, scoped host permissions, update policy and DPAPI vault entry remained usable. A separate original 0.6.4 installation used the pinned manual helper and its installed trust key to verify and apply 0.6.7 directly. It retained its document, installation ID, stable channel and disabled update policy. [Published 0.6.7](https://github.com/halatao/loefo/releases/tag/preview-v0.6.7) · [Release checks](https://github.com/halatao/loefo/actions/runs/48837186989)

## References retained for compatibility

| Where the former name occurs | Why it remains |
| --- | --- |
| Windows install records, the original launcher, native host `com.tabora.browser` and the old registry and state paths | Chrome, Edge and installed MCP clients may still use the recorded path or identifier during and after an update. |
| Unpacked and Store extension identities, stored profile/session keys, vault data and local broker identifiers | An update must reconnect to the same installation. Changing its keys or identity can strand the existing profile, permissions or encrypted data. The two [extension IDs](../extension-identities.json) have separate storage. |
| Browser injection symbols `__taboraOperation`, `__taboraSensor`, `__taboraFileTransfer`, `__taboraSiteAbort`, `__taboraFrameListener`, and the frame message `taboraFrameGeometry` | The worker and scripts already injected in open tabs use these keys to revoke prior observers, cancel pending actions and exchange frame coordinates. |
| MCP `taboraNotice` field, old server/command names and `TABORA_*` environment aliases | Existing configurations and callers can retain their launch, data-directory, file-root and notice handling behavior. Current configuration examples use `LOEFO_*`. |
| Original GitHub slug, release asset names and signing configuration | The 0.6.6 bridge uses the original repository and archive names so that older updaters can verify it. Version 0.6.7 uses the Loefo repository and archive names. The same release key, extension keys and release sequence are used across the rename. |
| Historical evidence | Dated reports and benchmark data record the version and product actually evaluated. The evidence summarizer retains its input keys. The Store submission and signing-readiness record retain their submitted names, original URLs and artifact hashes. Copyright attribution remains with the original contributors. |
| Migration and compatibility fixtures | Windows upgrade, profile, MCP and release tests exercise old values as inputs. A clean-install test alone cannot protect existing users through the rename. |

Run `node scripts/check-browser-brand.mjs` to check every source path and classify remaining legacy references in repository text files. To inspect the full repository inventory, run `git grep -in -I tabora` and `git ls-files -- "*tabora*"`. The [release guide](distribution.md) covers the package layout, channel selection and Store identity.
