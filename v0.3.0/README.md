## Headquarters 0.3.0 · Private beta

Mac users can now drag **Headquarters.app** into Applications. The app has its own window and runs without Terminal. New workspaces start empty and guide you through four setup steps.

### Download Headquarters

| Device | File |
|---|---|
| Mac with an Apple M-series chip | `Headquarters-Mac-Apple-Silicon.zip` |
| Mac with an Intel processor | `Headquarters-Mac-Intel.zip` |
| Windows x64 | `Headquarters-Windows-x64.zip` |
| Linux x64 | `Headquarters-Linux-x64.zip` |
| Portable browser edition with Node.js 22.18 or newer installed | `Headquarters.zip` |

Check the ZIP against `SHA256SUMS.txt`. The four platform downloads include Node.js. The automatic GitHub **Source code** archives are for developers.

### Install on Mac

1. Check **Apple menu → About This Mac** for the chip and macOS version. Both Mac editions require macOS 13.5 or later.
2. If upgrading from the browser, choose **Settings → Export backup** there first. Quit the old launcher before opening the new app. The Mac app uses separate local storage.
3. Double-click the ZIP in Finder, drag **Headquarters.app** into **Applications** and open it. Use **Command-Q** to quit the app and stop its companion.

**Mac beta limitation** — The app is ad hoc signed. It lacks Apple Developer ID signing and notarization. Gatekeeper may block it. Respect system warnings. Native launch on macOS still needs testing. Browser, companion and simulated authorization tests ran in Linux.

Windows, Linux and portable users should extract the entire ZIP, read **START HERE.txt** and keep the included launcher running during use.

### First launch

- Choose a display name or restore your previous backup. Reconnect providers and file permissions separately after a restore.
- Use the offline planner or connect an eligible ChatGPT account, OpenRouter or local Ollama model. Confirm provider terms, access and any charges first. Tests used simulated providers. Plan access may vary.
- Import an ICS calendar, files or notes. Choose the categories to show first in your feed and daily brief. Add an entry or copy a note to begin. The feed is built from your own entries.
- You can skip or resume setup and return through **Settings → Review setup**. The optional sample is available in Settings. Loading it replaces your workspace after confirmation.

No Headquarters account is required. The workspace is stored locally in readable form. Keep encrypted backups and check the selected context before sending messages to a provider.
