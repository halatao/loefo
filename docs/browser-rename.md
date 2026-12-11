# Browser rename and upgrade

Loefo is the framework name. **Loefo Browser** is the existing browser module, formerly **Tabora Browser**. The Linux module is called **Loefo Desktop**. Browser tool names such as `browser_state`, their arguments and their results continue to work with existing callers.

## What users need to do

- **Existing Windows package.** Finish any active work, install the signed update and reconnect the MCP client. Keep the existing unpacked extension, profile and data directory. Use the launcher in the original installation folder, then run `doctor --require-profile` to verify the connection. The `tabora.exe` alias supports existing launch commands.
- **Existing source checkout.** Keep the checkout at its original path and follow the [source update procedure](updates.md#updating-an-existing-installation). Existing Chrome/Edge unpacked profiles can reload the same extension. Verify the selected profile ID and the existing vault setting.
- **New installation.** Follow the [Browser setup](../README.md#get-started). New package installations use `%LOCALAPPDATA%\Programs\Loefo` and a fresh default data directory of `%LOCALAPPDATA%\Loefo`. An existing state binding or a legacy data directory is reused. An explicit `LOEFO_STATE_DIR` takes precedence.
- **MCP clients.** A fresh setup registers the Browser server under `loefo`. Existing `tabora-browser` registrations can still call the original launcher. Keep one registration for the same host in each client. Review the server's environment and allowed file roots before replacing an entry.

## References retained for compatibility

| Where the former name occurs | Why it remains |
| --- | --- |
| Windows install records, the original launcher, native host `com.tabora.browser` and the old registry and state paths | Chrome, Edge and installed MCP clients may still use the recorded path or identifier during and after an update. |
| Unpacked and Store extension identities, stored profile/session keys, vault data and local broker identifiers | An update must reconnect to the same installation. Changing its keys or identity can strand the existing profile, permissions or encrypted data. The two [extension IDs](../extension-identities.json) have separate storage. |
| Browser injection symbols `__taboraOperation`, `__taboraSensor`, `__taboraFileTransfer`, `__taboraSiteAbort`, `__taboraFrameListener`, and the frame message `taboraFrameGeometry` | The worker and scripts already injected in open tabs use these keys to revoke prior observers, cancel pending actions and exchange frame coordinates. |
| MCP `taboraNotice` field, old server/command names and `TABORA_*` environment aliases | Existing configurations and callers can retain their launch, data-directory, file-root and notice handling behavior. Current configuration examples use `LOEFO_*`. |
| Original GitHub slug, release asset names and signing configuration | The 0.6.6 bridge uses the original repository and archive names so that older updaters can verify it. The planned 0.6.7 cutover uses the Loefo repository and archive names. The same release key, extension keys and release sequence are used across the rename. |
| Historical evidence | Dated reports and benchmark data record the version and product actually evaluated. The evidence summarizer retains its input keys. The Store submission and signing-readiness record retain their submitted names, original URLs and artifact hashes. Copyright attribution remains with the original contributors. |
| Migration and compatibility fixtures | Windows upgrade, profile, MCP and release tests exercise old values as inputs. A clean-install test alone cannot protect existing users through the rename. |

Run `node scripts/check-browser-brand.mjs` to check the panel, extension sources, current Browser guides and brand assets. To inspect the full repository inventory, run `git grep -in -I tabora` and `git ls-files -- "*tabora*"`. The [release guide](distribution.md) covers the package layout, channel selection and Store identity.
