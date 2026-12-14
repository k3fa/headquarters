# Headquarters for macOS

The executable is an Objective-C AppKit host for a persistent WKWebView. It launches the bundled Node.js companion through NSTask with argument arrays and a private pipe. Closing the pipe stops the companion if the host exits unexpectedly. A busy port produces an error instead of attaching to an unknown service.

Only the AppKit window receives the random launch ticket and its short-lived session cookie. The app opens external provider approval in the system browser. The original window must finish the flow using the separate binding or PKCE verifier. No password form or cloud Headquarters account is required. Browser, Mac and development workspaces are independent.

## Native development

On macOS 13.5 or later, install Xcode Command Line Tools, Node.js 24 with npm, and Python 3.10 or newer. Run `./script/build_and_run.sh` or the Codex **Run** action. The script builds the renderer, compiles the host against the installed SDK, stages a local ad hoc app under `.mac-build` and launches it with Launch Services. The optional `--verify` flag checks the process and child listener. The `--debug`, `--logs` and `--telemetry` flags attach local developer tools. No remote telemetry is collected.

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
