## Headquarters 0.5.1 · Beta

This patch fixes a crash when Headquarters reads the response from Apple Mail during account discovery or syncing. It keeps your existing workspace and uses the same read-only access.

**Already on 0.5.0?** Back up your workspace. Choose **Headquarters → Check for Updates…** and confirm **Install and Reopen**. In Settings, check for **0.5.1 (build 501)**. Open Apple Mail, then try **Connections → Connect mail and calendars → Find accounts** again.

### Downloads

| Device | Download |
|---|---|
| Apple silicon Mac (M-series) | `Headquarters-Mac-Apple-Silicon.zip` |
| Intel Mac | `Headquarters-Mac-Intel.zip` |
| Windows x64 | `Headquarters-Windows-x64.zip` |
| Linux x64 | `Headquarters-Linux-x64.zip` |
| Portable source edition, requires Node.js 22.18 or later | `Headquarters.zip` |

Check your ZIP against `SHA256SUMS.txt`. Every edition includes the [source code](https://github.com/k3fa/headquarters/tree/v0.5.1).

### On Mac

Use Apple menu → About This Mac to check your processor. Requires macOS 13.5 or later. This beta is ad hoc signed and has no Apple Developer ID signature or notarization. Gatekeeper may prevent opening or replacing it. Respect macOS security warnings.

- **First installation** — Unzip and drag Headquarters.app into Applications. Open it, choose a display name or skip setup, and connect only the accounts you want. No Terminal or Headquarters account is needed.
- **Upgrading from 0.4.1** — Export a backup first. Keep the new Mac ZIP intact. In Headquarters, use **Settings → App updates → Choose update ZIP…** and confirm **Install and Reopen**. If your browser automatically extracts downloads, retain the original ZIP or use one that leaves downloads zipped.
- **Upgrading from 0.3.0** — Export a backup, quit with Command-Q and replace the old copy in Applications.
- **Future updates** — Choose **Headquarters → Check for Updates…** or **Settings → App updates → Check for updates**. Headquarters checks GitHub, downloads a newer version for this Mac if available, and verifies the release signature. Review the version and confirm **Install and Reopen**. The previous copy is kept for recovery.

### Connect your accounts

1. In **Connections → Connect mail and calendars**, use **Open Internet Accounts** if you need to sign in through macOS. Enable Mail and Calendars there.
2. Keep Apple Mail open, choose **Find accounts**, select the accounts or services you want and choose **Start syncing**. Calendar and Automation access may prompt separately.
3. Use **Connect a Drive folder** for iCloud Drive, Google Drive for desktop or OneDrive folders available in Finder. Sign in to the appropriate Mac app first.
4. Direct Google and Microsoft browser sign-in requires a [configured desktop OAuth registration](https://github.com/k3fa/headquarters/blob/v0.5.1/companion/SOURCES.md). Provider credentials are not bundled.

The first scan starts after consent. Refreshes run about every 15 minutes after a completed scan while Headquarters is open and visible. Keep it open for larger accounts. The sync index covers available mailboxes, up to 20,000 text characters per message, accessible calendars in a rolling 25-month window each way, and file names, folders and modification dates. It skips attachments and file contents. Large mailboxes can reach storage or provider limits.

### Your work plan and privacy

Suggested work fits around your calendar and timed tasks between 9 AM and 5 PM. Choose the suggestions to save or dismiss. The feed highlights upcoming events, mail and changed files. Browse and search the full synced index in Connections. You can pause, refresh or disconnect a source there.

Synced data is readable locally. Use a trusted device. Headquarters does not change your originals or send email. Synced items are excluded from Chat, workspace backups and calendar exports. Any tasks or copies you create separately are workspace records. Disconnecting removes the corresponding sync cache. Revoke consent with the provider or in macOS settings if needed.

The packaging check rejects the invalid Mail method in both previous Mac builds. The new downloads passed this check and browser tests with synthetic accounts on Linux. The native Mac test needs macOS. Live macOS permissions, provider approval, Keychain, installation and relaunch still need testing on a Mac.
