## Headquarters 0.2.5 · Private beta

Plan your day, manage tasks and projects, keep notes and try AI chat from your own computer. The sample workspace uses fictional data. The built-in planner works without an account.

### Choose a download in this folder

| Device | File |
|---|---|
| Mac with an Apple M-series chip | `Headquarters-Mac-Apple-Silicon.zip` |
| Mac with an Intel processor | `Headquarters-Mac-Intel.zip` |
| Windows x64 | `Headquarters-Windows-x64.zip` |
| Linux x64 | `Headquarters-Linux-x64.zip` |
| Any supported system with Node.js 22.18 or later already installed | `Headquarters.zip` |

The platform ZIPs include Node.js. The Mac packages require macOS 13.5 or later. Check **Apple menu → About This Mac** for the chip or processor. The GitHub **Source code** archives are for developers who want to build the app themselves.

### First launch

1. Compare the ZIP's SHA-256 with the matching line in `SHA256SUMS.txt`. Extract the entire ZIP into a fresh folder.
2. Open `Start Headquarters.command` on Mac, `Start Headquarters.cmd` on Windows or `Start Headquarters.sh` on Linux. Keep the terminal open. The app runs in your browser on this computer. Press Control-C in the terminal to stop it.
3. Try the sample. When ready, use **Settings → Start fresh** to clear the sample and all edits. If you already have work to keep, export an encrypted backup first. Read `START HERE.txt` for details.

### Privacy and limitations

- Use a trusted computer. Each browser profile has its own workspace stored locally in plain text. Clearing browser storage can delete your work. Keep encrypted backups private.
- Connect only your own accounts through **Connections**. Check the selected context before sending a request. Provider eligibility and fees vary. ChatGPT plan access uses a provider preview and is unverified for this private distribution.
- The launchers are unsigned. If your system blocks a launcher, respect the warning. Mac and Windows archives passed structural checks. Runtime testing took place on Linux. Provider tests used simulated endpoints.
