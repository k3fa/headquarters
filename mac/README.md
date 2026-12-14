# Headquarters for macOS

The executable is an Objective-C AppKit host for a persistent WKWebView. It launches the bundled Node.js companion through NSTask with argument arrays and a private pipe. Closing the pipe stops the companion if the host exits unexpectedly. A busy port produces an error instead of attaching to an unknown service.

Only the AppKit window receives the random launch ticket and its short-lived session cookie. The app opens external provider approval in the system browser. The original window must finish the flow using the separate binding or PKCE verifier. No password form or cloud Headquarters account is required. Browser, Mac and development workspaces are independent.

## Calendar and email permissions

The native bridge accepts fixed requests from the current authenticated main document. One-time imports use EventKit for a selected calendar and AppleScript for selected messages. Automatic sync requires a separate explicit connection. Internet Accounts opens a fixed System Settings pane. A fixed JavaScript for Automation worker asks Apple Mail for paginated messages using the selected account identifier. Mail must be running. EventKit expands the chosen source in local two-month windows across a rolling 50 months. A system folder picker creates a local bookmark for metadata-only directory traversal. No password or user-supplied script crosses the bridge. [Direct OAuth](../companion/SOURCES.md) is a separate opt-in capability of the local companion.

On a test Mac, use a disposable local calendar and synthetic messages. Check the Calendars and Automation prompts separately. Deny each grant, check that a file import still works, then grant access and retry. Verify the correct account, calendar, all-day and repeated events, selection limits, partial imports and duplicate handling. Revoke access in System Settings and confirm the next read fails safely. Clearing permissions does not remove saved records. Test the previous signed app upgrade with a backup first. Ad hoc signatures may require permissions again after an upgrade.

## Mac updates

Settings reads the installed version and processor from the native host. Check for Updates reads a fixed public GitHub channel derived from the release URL stored in the app. Network requests run only upon an explicit check. The bundled helper reads downloads/latest.json and the matching versioned Mac ZIP. It rejects redirects, oversized responses, an invalid checksum, mismatched processor, version or signing key. Verified bytes are written to a private temporary directory with macOS quarantine. View releases opens GitHub in the system browser. The host accepts no URL, script, key or local file path from the web view. The native file picker lets the user choose a ZIP. Verification and installation occur locally with the bundled runtime. A signed newer version for the same architecture, an explicit AppKit confirmation and a second verification of the same bytes are required.

The updater checks archive paths, executable architecture, bundle identity and code signatures before asking the original process to exit. It retains the previous app in a private .Headquarters-* directory beside the installation for recovery. If replacement or opening fails, it attempts to restore and reopen the previous version. Gatekeeper and quarantine remain in force. A successful open request does not prove the new process completed startup. Keep an independent backup. Test upgrades, cancellation, App Management permissions, locked files, rollback and Gatekeeper on a real Mac before wider use.

### Preparing release ZIPs

Only the public Ed25519 verification key is in mac/public.pem. The release signing key must stay outside the checkout and build artifacts. For an authorized release build set HQ_UPDATE_KEY to the path of the private PEM file, readable only by the release operator. Set HQ_RELEASES_URL to the public GitHub releases page without credentials, query strings or fragments. Run the platform builder described below. Only the release URL and public key are distributed. Builds without the private key can be used for development but cannot be installed through the updater.

After both Mac ZIPs have been signed, run `node mac/channel.mjs /path/to/downloads` to produce the release manifest on standard output. Store the signed ZIPs in the downloads branch under `vMAJOR.MINOR.PATCH/`. Verify the downloads, then publish the new root `latest.json` on that branch. Retain earlier versions. Never rebuild the same version with different bytes.

The signed ZIP comment binds the release version, CPU and SHA-256 digest of the original ZIP. Recreating or changing the ZIP invalidates the signature. Retain the original file. Future releases must use the same signing identity and a greater three-part version. Changing the verification key without an authenticated migration requires a new manual installation. This signature verifies a release within Headquarters and is separate from Apple notarization.

## Native development

On macOS 13.5 or later, install Xcode 15 or later with Command Line Tools, Node.js 24 with npm, and Python 3.10 or newer. Run `./script/build_and_run.sh` or the Codex **Run** action. The script builds the renderer, compiles the host against the installed SDK, stages a local ad hoc app under `.mac-build` and launches it with Launch Services. The optional `--verify` flag checks the process and child listener. The `--debug`, `--logs` and `--telemetry` flags attach local developer tools. No remote telemetry is collected.

## Release build

Run `npm ci`, `npm run package` and `npm run test:release`. Run `CHROMIUM_PATH=/path/to/chromium node --test companion/test/desktop.smoke.mjs` with an installed Chromium and repeat with `HQ_TEST_WEBKIT=1` using Playwright WebKit. The tests use isolated synthetic accounts. They exercise the companion and renderer with a simulated native navigation delegate.

Use the pinned official runtime distributions described in the root README. Set `RCODESIGN` to the executable for apple-codesign 0.29.0. On a Mac, the release builder uses the system SDK with xcrun clang. The Linux cross-build uses `ZIG` pointing to Zig 0.14.1 and `LD64` pointing to LLVM's ld64.lld 19.1.7. The SDK-free headers and link metadata contain only the declarations needed by this host. Build both Mac editions together with the other downloads using `python3 -B scripts/release.py --runtimes /path/to/runtimes --out /path/to/downloads`.

Each Mac ZIP contains one Headquarters.app. The builder checks the host's Mach-O architecture and imports, code pages, Info.plist and sealed resources, icon, version, executable permissions, source package and upstream Node binary. The code signature is ad hoc and does not provide an Apple-verified publisher identity.

## Checks before wider distribution

Run a clean installation on each supported processor. Verify first run, import, encrypted export, sign-in, selection of context, closing and reopening the window, quitting, and migration from the browser. Test an app launched from Downloads and one moved into Applications. A Linux build cannot verify these behaviors on macOS.

Use a trusted Mac to inspect the downloaded copy with the following commands.

```sh
app="/Applications/Headquarters.app"
plutil -lint "$app/Contents/Info.plist"
codesign -dvvv --entitlements :- "$app"
codesign --verify --deep --strict --verbose=2 "$app"
codesign -dvvv --entitlements :- "$app/Contents/Resources/runtime/node"
spctl -a -vv "$app"
```

An ad hoc build may fail Gatekeeper assessment. Respect the result. For Developer ID distribution, verify the signing identity, review the nested runtime's signature and required entitlements, sign the app with hardened runtime and a trusted timestamp, submit the final archive to Apple with notarytool and staple the accepted ticket before recreating the ZIP and checksums. Verify Gatekeeper on a newly downloaded copy. No signing credentials are included here.
