## Headquarters 0.4.1 · Private beta

**Connections → Calendar and email** now works with the accounts you have in Apple Calendar and Mail. You can also use either option during setup. Select what to keep before saving anything. This version also adds **Headquarters → Update Headquarters…** for future releases.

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
2. If upgrading, use **Settings → Export backup** and quit the old copy with **Command-Q** first. Replacing the Mac app keeps its workspace. When switching from a browser, choose **Restore backup** on first launch.
3. Double-click the ZIP in Finder, drag **Headquarters.app** into **Applications** and open it. Use **Command-Q** to quit the app and stop its companion.

**Mac beta limitation** — The app is ad hoc signed. It lacks Apple Developer ID signing and notarization. Gatekeeper may block it. Respect system warnings. The Calendar and Mail permissions and connections still need testing on macOS. Browser, companion and simulated authorization tests ran in Linux.

Windows, Linux and portable users should extract the entire ZIP, read **START HERE.txt** and keep the included launcher running during use.

### Install this update and future versions

If you have 0.3.0, back up your workspace, quit with Command-Q and drag the new app into Applications to replace it. From 0.4.1 onward, choose **Headquarters → Update Headquarters…** or **Settings → App updates**. Select **View releases**, sign in to GitHub in your browser if asked and download the ZIP shown for your Mac. Keep the downloaded ZIP intact. Select **Choose update ZIP…** to verify the release signature and version locally. Confirm **Install and Reopen** to finish. The app must be in Applications. Respect macOS warnings.

### Connect your calendar and email

- Choose **Connect Apple Calendar → Show calendars** and select one calendar. Preview up to 200 events starting within the next 30 days. Check the ones to add.
- Select up to 25 messages in Apple Mail, return to Headquarters, then choose **Connect Apple Mail → Preview selected messages**. Expand an excerpt, check messages and save them as notes. Each note can include up to 20,000 characters of message text. Attachments are left out.
- For Gmail, Google Calendar or Outlook, add missing accounts in **Mail → Add Account** or **Calendar → Add Account** on your Mac. Headquarters does not ask you for their passwords.
- To use a file on any platform, import an **.ics** calendar or a single **.eml** email, up to 4 MB each.

Imports are local copies. Headquarters does not change the originals, send mail or run background sync. Check your selected context before sharing anything with an AI provider. You can revoke access in **System Settings → Privacy & Security → Calendars** or **Automation**. Saved copies remain in your workspace.

### First launch

- Choose a display name or restore your previous backup. Reconnect providers and file permissions separately after a restore.
- Use the offline planner or connect an eligible ChatGPT account, OpenRouter or local Ollama model. Confirm provider terms, access and any charges first. Tests used simulated providers. Plan access may vary.
- Import an ICS calendar, files or notes. Choose the categories to show first in your feed and daily brief. Add an entry or copy a note to begin. The feed is built from your own entries.
- You can skip or resume setup and return through **Settings → Review setup**. The optional sample is available in Settings. Loading it replaces your workspace after confirmation.

No Headquarters account is required. The workspace is stored locally in readable form. Keep encrypted backups and check the selected context before sending messages to a provider.
