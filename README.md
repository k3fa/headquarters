# Headquarters

**[Download Headquarters 0.5.3 for Mac, Windows or Linux](https://github.com/k3fa/headquarters/releases/tag/v0.5.3)** · Beta

Mac users can connect Mail, Calendar and Drive folders, then see a suggested work plan and feed. The [v0.5.3 source tag](https://github.com/k3fa/headquarters/tree/v0.5.3) matches the source shipped in every download. The Mac beta is ad hoc signed and has not been notarized by Apple.

A private, local-first daily workspace with a planner, a personal feed and a chat that proposes changes for review. You can get started offline. You do not need a Headquarters account.

## Get started on Mac

1. Open **Apple menu → About This Mac**. Choose the Apple silicon ZIP for an M-series chip or Intel ZIP for an Intel processor. Both require macOS 13.5 or later.
2. Compare the ZIP with the SHA-256 checksum supplied with the release. Extract it in Finder, drag **Headquarters.app** to **Applications** and open it. The Mac app contains its own WebKit window and starts its local companion automatically. No Terminal window or separate Node.js installation is needed.
3. This beta build has an ad hoc signature. It has no Apple Developer ID signature or notarization. Gatekeeper may block it. Respect security warnings and use the browser version if necessary.
4. Close the window with Command-W. Click Headquarters in the Dock to reopen it. **Command-Q** quits the app and stops its companion. If port 4317 is busy, close the previous local Headquarters launcher before opening the app.

**Already using Headquarters.app?** Export an encrypted backup in Settings. If you have 0.4.1, leave the new ZIP intact and choose **Settings → App updates → Choose update ZIP…**. Confirm **Install and Reopen**. If you have 0.3.0, quit with Command-Q and replace the app in Applications. Check your workspace after the upgrade. Use **Restore backup** if needed.

**Moving from a browser?** The native Mac app has its own storage. In the old version use **Settings → Export backup** first. Choose **Restore backup** on the first setup screen, or restore from Settings later. Keep the original copy until you have checked the result. Reconnect providers and file permissions separately. The Mac app imports copies of files. Persistent file links require a supported browser.

## Updating the Mac app

**If the updater asks you to move an app that’s already in Applications**, export an encrypted backup in Settings. Download the Mac ZIP for your processor from the [0.5.3 release](https://github.com/k3fa/headquarters/releases/tag/v0.5.3). Quit Headquarters with Command-Q. Unzip the download in Finder and drag Headquarters.app into the same Applications folder. Choose **Replace**, open the new copy from Applications and confirm **0.5.3 (build 503)** in **Settings → App updates**.

Version 0.5.3 keeps Save, Cancel and Delete visible in short event windows. Hover over a timed event in Week or focus it with the keyboard to see the full title and time range. Press Escape to dismiss the preview. Click, tap or press Enter to open the event. Each Work plan filter now explains its own empty state.

Needs attention and the local planner show ongoing and upcoming overlaps for today. All-day entries and back-to-back meetings do not count as timed conflicts. Ask the local planner for conflicts on a specific other date to check the entire day. Calendar questions respect the selected context. Chat does not read the separate sync cache.

This release retains the 0.5.2 updater repair, which separates checks for the installed app, temporary storage and replacement permissions. It includes the 0.5.1 fix for a crash while finding Apple Mail accounts or reading a mailbox. Keep Apple Mail open during discovery and syncing.

In 0.5.0 and later choose **Headquarters → Check for Updates…** or **Settings → App updates → Check for updates**. The app checks the public GitHub downloads branch over HTTPS. If a newer release is available, Headquarters downloads the Mac build for the installed architecture and verifies its checksum and Ed25519 release signature. Review the version and select **Install and Reopen**. You can cancel before installation. The previous copy is retained for recovery. You can also use **Choose update ZIP…** with an intact, signed download.

The updater runs on demand. It never asks for a GitHub token or sends your workspace anywhere. Keep Headquarters.app in Applications on your Mac, in your home folder’s Applications folder, or in Applications at the root of a writable volume. The updater recognizes Finder’s numbered copies and replaces only the running copy. Checking for an update does not require write access to Applications. Installing one does. Save unfinished edits first. Keep a backup and respect macOS security warnings. If macOS prevents an update, keep the last working copy and use the verified manual download when permitted.

The release signature is separate from Apple Developer ID signing and notarization. The Mac app does not check for new versions in the background.

## Other downloads

For Windows, Linux or the portable edition, read [START HERE.txt](START%20HERE.txt). The platform packages include Node.js. The portable ZIP requires a trusted installation of Node.js 22.18 or newer. The browser edition opens at [Headquarters on your computer](http://127.0.0.1:4317). Keep that launcher running for local provider access.

The portable launchers check for a compatible Node.js version and check the app and companion files against `release.json`. For incomplete or mixed files, extract the entire download into a new folder. The hashes inside the ZIP detect extraction problems but cannot authenticate its publisher.

## First launch

Start with an empty workspace. Give it an optional display name, connect your own provider or stay with the offline local planner, and import an ICS calendar, notes or files. Your setup progress is saved on this device. **Skip setup** opens your brief and **Settings → Review setup** lets you revisit these choices. Saved workspaces continue to open normally.

Choose categories to prioritize in **For you** and the brief. Add your first entry or copy a selected note. The feed combines your entries with recent items from connected accounts. Choosing interests does not subscribe you to external publishers. **Latest** and **Saved** keep their existing order.

## Connect an account

Open **Connections → Accounts** or use **Your data** during setup. Account access is optional. The desktop edition reads sources you explicitly connect. The hosted website keeps file imports and has no access to accounts on your Mac.

1. On Mac, choose **Connect mail and calendars**. If you need a new account, use **Open Internet Accounts** and sign in to Google, Microsoft Exchange, iCloud or another supported service in System Settings. Enable Mail and Calendars there. Leave Apple Mail open and allow time for it to download your mail.
2. Choose **Find accounts**. macOS may require full access to Calendars and Automation permission for Mail. Choose a Mail account and a Calendar account independently. Leave either unselected to skip it. Choose **Start syncing**. Repeat under **Add account or folder** for other accounts.
3. Choose **Connect a Drive folder** for a folder in Finder. Sign in to Google Drive for desktop or OneDrive in its Mac app first, or use a folder in iCloud Drive. Select the folder and start syncing.
4. Direct Google and Microsoft sign-in is also supported in downloaded editions with a [configured OAuth desktop registration](companion/SOURCES.md). This build does not ship provider credentials. The Mac options above work independently.

The first scan begins immediately. Subsequent scans start about 15 minutes after the last completed scan while the app is open and visible. A large mailbox can take a long time or reach provider or device storage limits. The app processes pages of records, keeps the last successful results through an interruption and reconciles deletions after a complete scan. **Browse synced items** searches the full local index. Open a connection to sync now, pause, resume, or disconnect and remove its local data. A single direct provider sign-in manages its selected services together.

- **Mail** reads every mailbox the account makes available, including archives, sent items, junk and deleted mail where supported. There is no fixed total message count. The local index stores up to 20,000 characters per message and skips attachments. Some messages may only have previews. Keep Apple Mail open for the Mac connection.
- **Calendar** reads accessible calendars under the chosen account. Recurring events expand over a rolling 25 months before and after today. Synced events are read-only and excluded from calendar exports.
- **Drive** indexes names, available folders and modification dates. File contents are excluded. The Mac folder option traverses visible files and skips links, packages and hidden files.
- **Work plan** suggests up to six actions based on upcoming meetings, mail, updated files and your existing tasks. It looks for free time between 9 AM and 5 PM local time. Suggestions are generated on your device. You can dismiss them or save a task after review. **Feed → For you** highlights upcoming events and recent changes. **Latest** uses activity times.

The synced index is stored in readable form on this device, outside workspace backups, calendar exports and AI context. Protect your device. If you explicitly create a task or copy information to a workspace record, that copy can be backed up or selected for Chat. Restoring or resetting the workspace disconnects synced sources. Disconnecting leaves the originals intact. You may also revoke access with the provider or in macOS privacy settings. The app cannot send, delete or edit mail, create external meetings or upload files.

## One-time calendar and email imports

Choose **Connections → Calendar and email** or use **Your data** during setup. You can review and save local copies without providing passwords to Headquarters. Imports run only when you ask. Changes and deletions do not sync automatically in either direction.

- **Apple Calendar** — Choose **Connect Apple Calendar → Show calendars**. Allow access and select a calendar. Review up to 200 events starting today through the next 29 local days. Select events and click **Import**. The Calendar toolbar also opens this picker. The app copies titles, dates, times, durations and locations. It leaves out attendees and event notes.
- **Apple Mail** — Select up to 25 messages in Mail. Return to Headquarters and choose **Connect Apple Mail → Preview selected messages**. Check the sender and expand **Show excerpt** before choosing which messages to save. Each becomes a searchable note with a subject, sender, date and up to 20,000 characters of text. This one-time action reads only the selected messages.
- **Gmail, Google Calendar, Outlook and other accounts** — Use accounts already in the Mac apps. If an account is missing, add it with **Calendar → Add Account** or **Mail → Add Account** in the corresponding Apple app. Headquarters does not ask for separate Google or Microsoft credentials.
- **Other platforms or file imports** — Choose **Import calendar** for an iCalendar file (.ics) or **Import email** for one saved message (.eml). On Mac, use the file option inside each dialog. Files are limited to 4 MB. Email files accept up to 80,000 decoded characters and omit attachments. HTML mail becomes plain text without loading remote content. If a protected or unsupported message cannot be read, paste your chosen excerpt into **Add note**.

The Mac app asks for permission on first use. macOS can require full calendar access to read events and Automation permission to ask Mail for the selection. To review or revoke these permissions, open **System Settings → Privacy & Security → Calendars** or **Automation → Headquarters**. Previously saved copies stay in Headquarters until you remove them. Repeating an import skips recognized duplicates and preserves edits. Imports do not send anything to AI. Check your selected Chat context before sharing calendar or note content.

## A first day

1. The fictional sample is optional in Settings and replaces the current workspace after confirmation. Add an event, a priority and a project under **New**. Mark tasks done from the brief. Use the date controls to move through the calendar.
2. Open **Connections**. Add a note, import a text file, or import an ICS calendar. Review the count and skipped items before saving. A linked file is checked only when you explicitly refresh it on a compatible device.
3. Use the local planner to ask “What needs attention?” or “Find time to focus”. Try “Add a task to draft the agenda tomorrow” and approve the proposal only if it looks right.
4. For an AI model, select **Connections** and choose a provider. After sign-in, open **AI chat** and use the paperclip to select and inspect the information to include. The brief composer opens a draft without sending it.
5. Use **Work plan** for longer lists, **Feed** for reading and comments, **Projects** for milestones, **Career** for a record of work, and **Leadership** for goals and reflections. **Updates** covers seven days and **History** retains the latest 500 logged changes. Search with Control-K or Command-K.

## Searching multilingual records

Search recognizes equivalent Unicode spellings, including precomposed and combining characters. Feed and History also match Latin letters without their accents. Japanese voicing marks and Hindi vowel signs remain distinct. Searches leave the original record text intact.

## Changes for review

Select one or more open tasks with **Add context → Choose individual tasks** in Chat. With the local planner, the default scope already includes the workspace on this device. Connected models start with no workspace data. Inspect the preview before sending. A task’s name, open status, priority, date, time and short reference can be shared. Its private notes, external link and internal record ID stay out of the task selection.

Try “Move Review homepage concepts to tomorrow at 2 PM” in the sample, then “Mark Review homepage concepts as done”. Edit requests support one exact task title at a time. An ambiguous title needs a narrower selection. Apply only after checking Current and Proposed. Changing a task or leaving the review context can invalidate a suggestion. After reopening the app, ask again for any unfinished edit. You can still discard the old suggestion. Chat proposals cannot delete records.

## Working offline and across tabs

- If another tab edits or deletes a record you have open, check the warning before saving. **Save as new** keeps an independent copy where available. For records tied to another item, use **Copy text** before loading the latest version.
- If a save fails, keep the tab open and choose **Try saving again**. If another tab has already saved changes, **Export a copy** saves this tab’s workspace as plain, unencrypted JSON. Protect that file. Copy any unfinished form or chat text separately before choosing **Load latest**. After a reset or restore in another tab, use **Copy draft** to keep the text.
- If browser storage is cleared, an open tab can still have a copy. Choose **Save on this device** to keep it. A new tab may have already started a fresh workspace, so check for changes first.
- On a supported browser, offline use requires a successful first load and enough storage to cache the app. Headquarters checks the downloaded files against the build before installing an update. Save your work and close all older Headquarters tabs and app windows to switch to the new version.

## Moving data between installations

- **Settings → Export backup** offers an encrypted JSON file by default. Use a strong unique passphrase with 12 or more non-space characters and a maximum of 1,024 characters. Spaces are preserved. Save the passphrase separately. It cannot be recovered by Headquarters. Only the exported copy is protected. The live workspace, any plain exports and emergency recovery copies remain readable on disk.
- Select **Restore backup**, choose the JSON file, and unlock it if prompted. Review the record counts before confirming replacement. Old plain JSON backups are also accepted. The backup includes saved conversations and history. Provider sessions, synced items and linked file permissions stay outside it.
- Encryption uses the browser’s Web Crypto API. Each export gets a new random 16-byte salt and 12-byte nonce. PBKDF2 with SHA-256 and 600,000 iterations derives a 256-bit AES-GCM key. The format name is authenticated alongside the ciphertext with a 128-bit tag. No passphrase is stored in the workspace or sent to a server.
- The workspace can hold up to 4,000,000 UTF-16 code units in its serialized JSON. This includes the space used by field names, punctuation and escaped text. Most lists allow 10,000 records each. A chat can hold 5,000 messages. Browser storage quotas can be lower.
- If edits exceed a limit, the last readable workspace stays on the device. Keep the tab open. Use **Export a copy** for an unencrypted emergency copy of the current data. Reduce the over-limit collection or content in the app and confirm that the warning clears before closing. An oversized recovery copy must be reduced to fit the limits before restore.
- Choose UTF-8 files for backups, text imports and calendars. If a backup contains duplicate JSON keys or malformed UTF-8, use an intact copy or export it again from the source. A failed import leaves the current data in place.
- **Calendar → Export** saves a plain ICS file of local workspace events for the visible range or all dates. Review locations and notes before sharing. Times follow the local clock in the receiving calendar. Exported occurrences are independent events. This copies your schedule once and does not set up a live subscription.

## Provider choices

| Option | What it uses | Availability |
|---|---|---|
| Local planner | Built-in scheduling and search rules | No account or model required |
| ChatGPT | Sign in at OpenAI and consent to eligible plan or credit usage | Local companion, subject to OpenAI eligibility and limits |
| OpenRouter | Authorize on OpenRouter and select a model | Separate billing and third-party policies. The tab forgets the key on reload |
| Ollama | A compatible chat model already installed on the same computer | Local companion. Connect explicitly to check installed models |

An existing subscription to another product does not automatically cover API usage. No provider is asked to sign in through a Headquarters password form. There is no fallback to a different paid service. See [connection setup, privacy and provider references](companion/README.md).

## Scope and privacy

- Records are stored in this browser profile or Mac app in plain text. Use on a trusted device. Web, local and other devices have independent data. Export a private JSON backup before removing browser data, switching installations or replacing a workspace.
- Clearing a sample also removes edits. Restore replaces the workspace. Both require confirmation. Exported backups contain records and conversations, excluding provider credentials and file handles.
- Daily priorities, conflicts, milestones, reading order and recent changes derive from local records. Only connected sources refresh while the app is open. No source account access is required for the local planner. Reading a file does not enable future access unless you explicitly link it.
- Text, Markdown and CSV import as searchable notes. Calendar imports expand repeating events from 14 days back through 180 days ahead, with a limit of 500 events per file. Very frequent repeats, unsupported zones and invalid entries may be skipped. Review the preview before saving.
- For a recurring event, Headquarters applies the calendar’s time zone, exclusions and moved or cancelled occurrences before saving local times. An occurrence generated during a missing hour is skipped. A repeated local hour defaults to its first occurrence unless the file specifies an exact instant. Headquarters stores wall-clock times at minute precision, so after import it cannot distinguish two identical clock readings or retain the original offset. Durations on the schedule can differ from elapsed time on a clock-change day.
- Importing a calendar again skips duplicates. For a linked file, **Refresh** can update an unchanged meeting using its original occurrence ID. It preserves local edits and keeps previously saved events that have since been removed or cancelled at the source. Review those copies separately.
- Unsent chat and brief drafts stay in the same tab during sign-in. They are removed on return and accepted for up to ten minutes. Context selections reset on a provider or thread change.
- A remote provider receives the prompt, current local date and time, assistant instructions, selected context and recent turns disclosed by the chat interface. A model cannot run commands or directly write records. Review proposals before applying. Automatic summaries can be wrong.
- In **Add context**, turning off recent messages keeps them off for this chat with the current provider, account and model. **Clear all** also turns them off. Re-enabling starts with future turns. **Earlier messages in this chat** is a separate choice to include saved history. When retrying an unanswered question, the app includes that question once.
- If your ChatGPT account changes in another tab, check the active account in **Connections** before sending again. Headquarters won’t transfer an outstanding request to a different account. A rejected or expired model-list request can trigger one renewal. A submitted prompt is never replayed automatically.
- The app has no analytics. Provider sessions are separate from records. Disconnect in Connections and review the provider’s own usage and key settings.
- The local companion binds only to 127.0.0.1. Never expose it over a network. ChatGPT sign-in uses the locally hosted public-client flow. Hosting the app with direct plan access requires separate provider approval.
- Browser storage quotas vary. A warning means recent changes may only exist in memory. Export a copy before leaving. Use a separate browser profile for each person.

## Build and verification

Use a current Node.js 24 LTS release and npm. From the source directory run the following commands.

```sh
npm ci
npm run build
npm test
node --test companion/test/*.test.mjs
node companion/server.mjs --open
```

In another terminal, run `npm run e2e` with Chromium installed. Set HQ_BROWSER if the browser is outside the default location. The provider smoke tests use stubbed endpoints and temporary data. Run `HQ_DIST_SMOKE=1 CHROMIUM_PATH=/usr/bin/chromium node --test companion/test/chromium.smoke.mjs` on Linux. Live sign-in, eligibility and billing require a provider account. For an optional real local test with a model you have already installed, use `HQ_MODEL=qwen2.5:1.5b node scripts/live-local.mjs`. It opens an isolated sample workspace and checks a proposed task using the actual local model. Set `HQ_REVIEW_EDITS=1` as well to check a reviewed reschedule and completion with that same model. Results can vary.

## Rebuilding the downloads

On a Mac with Xcode Command Line Tools, Node.js 24 and Python 3.10+, use the repository’s **Run** action or `./script/build_and_run.sh --verify` to build and launch a separate development copy. Its bundle identifier keeps the development workspace separate. For distribution and verification details see [Mac build notes](mac/README.md).

Run `npm ci` with the supplied lockfile, then run the following commands with Node.js 24 LTS, npm and Python 3.10 or later. The release checks also need Chromium.

```sh
npm run package
npm run test:release
```

The first command stages a fresh build, verifies its assets and creates `dist/Headquarters.zip` and `dist/SHA256SUMS.txt`. Hosting uses the static files in dist. The second command checks the archive, runs packaging regressions on temporary copies and downloads the ZIP through both installation views in a local test browser. Set HQ_BROWSER to a Chromium executable if needed.

The package includes the source paths reviewed in `scripts/release-files.txt`. Keep this sorted list up to date when adding, moving or removing source files. The review test compares the list against the Git index in a checkout. Unlisted source files stay out of the ZIP. Unexpected files in public or the built app stop packaging. Run builds from a clean checkout without private data or local environment overrides. Run the launcher from a freshly extracted ZIP after modifying and rebuilding the app.

With the Mac tooling described in the build notes, generate all five editions using `python3 scripts/release.py --runtimes /path/to/runtimes --out /path/to/downloads` after `npm run package`. The script expects extracted darwin-arm64, darwin-x64 and linux-x64 folders with the official node-v24.24.0- prefix, plus a win-x64 directory containing node.exe and LICENSE. Verify the distributions against the official [Node.js checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt). The packaging script also checks the exact executables and licenses. Update their pinned SHA-256 hashes together with the Node version.

To compare repeated releases, use the same lockfile, Node, Python, zlib and runtime files. Compare the SHA-256 checksums in each output directory. Archive ordering, timestamps and executable flags are fixed. Different tool or compression versions can still change the bytes.

## Components and credits

React, React DOM, Scheduler, Lucide, Zod and ICAL.js are distributed with their respective licenses in the release. Inter and Source Serif 4 are bundled with their SIL Open Font Licenses in public. The alpine artwork and Headquarters mark were created for this prototype. The sign-in marks belong to [OpenAI](https://developers.openai.com/assets/siwc/sign-in-buttons/chatgpt-logo-white.svg) and [OpenRouter](https://openrouter.ai/brand/logos/transparent/glyph/svg/glyph-ink.svg). No provider endorsement is implied.
