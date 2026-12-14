# Local AI connections for Headquarters

The companion is an optional, single-user server for a trusted computer. The workspace and local planner work without an AI account. Both online providers require internet access and an explicit sign-in.

## Mac app

Drag Headquarters.app to Applications. Open it to start the companion automatically. Command-Q stops the companion. The system browser handles provider approval, then the original app window verifies the result. Sign-in may be cancelled from the app. The app uses a per-launch window session and a separate provider directory in `~/Library/Application Support/Headquarters/Provider/`. Do not share its contents. Use an encrypted workspace backup for migration, and sign in again on the new installation.

## Start a portable or browser-based release

1. Extract the complete Headquarters archive. Platform editions include Node.js. For the portable edition, install [Node.js](https://nodejs.org/en/download) 22.18 or a current LTS version.
2. Run the supplied Start script for your system, or open a terminal in the extracted folder and run `node companion/server.mjs --open`.
3. Keep the terminal open. Use [Headquarters on this computer](http://127.0.0.1:4317/) and open **Connections**. Stop the server with Control-C. To skip opening the browser, omit `--open`.

Keep the extracted folder intact. The launchers run `companion/check-install.cjs` to check the Node version and compare the built app and companion files with `release.json` before starting. When rebuilding from modified source, extract and run the newly generated ZIP. The companion uses built-in Node modules. From source, first run `npm ci` and `npm run build` in the project root.

The website and the local address have separate browser storage. To move your workspace, export a backup in Settings and restore it at your new address. Protect that backup as personal data. Provider credentials stay separate.

## Use a ChatGPT plan

Choose **Continue with ChatGPT**, sign in with OpenAI in the same tab and review the plan permission. Select the intended account and workspace. When connected, choose **Open chat** or **Use in chat**. The automatic model is the first visible model returned for your account. You can select another under Connections.

- Eligible requests draw from the chosen ChatGPT plan or permitted credits. Account, region, app and workspace limits can apply. Review access and spending at [Manage usage](https://chatgpt.com/settings/usage).
- This uses OpenAI’s documented public-client preview for open-source, locally run software. OpenAI decides eligibility. A commercial or remotely hosted deployment must [request access](https://developers.openai.com/siwc/request-client-id) separately.
- Sign-in grants no access to existing ChatGPT chats. The app sends your request, its instructions and the conversation or workspace context shown in Chat. Requests use `store: false` and no tools. No API key, Codex installation or existing CLI session is needed.
- In **Manage**, **Disconnect** attempts to revoke the renewable session, clears local tokens and remembers the account registration. **Forget account** also removes that registration from this computer. If remote revocation could not be confirmed, disconnect Headquarters in ChatGPT settings. Stopping the server alone keeps sign-in for next time.
- A declined or missing plan permission blocks requests. Continue again to grant it. For a usage limit, review **Manage usage**. Headquarters never retries a generation through a different provider.

## Use OpenRouter

Choose **Connect** beside OpenRouter. Check the credit limit, expiry and account on OpenRouter’s authorization screen before accepting. This creates a user-controlled OpenRouter API key. The page suggests a one-day expiry. A rejected key is cleared on an HTTP 401 response. The browser keeps the key only in memory, so a reload, a new login that navigates away or closing the tab ends access in that page. **Disconnect** clears the local key. [Revoke unused keys on OpenRouter](https://openrouter.ai/settings/keys), including keys left after reloads.

OpenRouter has independent billing. The default `openrouter/free` route selects from available free models and can use a different third party on every request. A custom model may spend your OpenRouter credits. Headquarters requests `data_collection: deny` and does not loosen that setting on failure. This restricts routing and can leave no eligible free provider. Retention policies can still vary. Check [privacy settings and provider policies](https://openrouter.ai/settings/privacy) before sharing sensitive content.

## Use an installed Ollama model

1. Run a current [Ollama](https://ollama.com/download) on this computer with a local text chat model already installed. For the strongest local-only setup, [disable Ollama cloud features](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) with `OLLAMA_NO_CLOUD=1` or Ollama’s server settings and restart Ollama.
2. Open **Connections** in the local app. Beside Ollama, choose **Connect**, then **Check installed models**. Pick the model you want and choose **Use in chat**.
3. **Disconnect** or reload to clear this tab’s connection. The local selection also expires after 12 hours or when the companion stops. To see newly installed models, reconnect.

Discovery starts only when requested. The companion calls only `127.0.0.1:11434`, never follows redirects or downloads models, and offers only installed chat models with recognizable local metadata. It skips [cloud models](https://docs.ollama.com/cloud/models), remote aliases and embeddings. Before sending text it rechecks the installed model’s digest, remote flags and chat support. If the model was replaced, reconnect. The daemon must be trustworthy. A custom proxy or a misconfigured server can misrepresent how it handles data.

[Ollama model list](https://docs.ollama.com/api/tags) · [Model details](https://docs.ollama.com/api-reference/show-model-details) · [Chat](https://docs.ollama.com/api/chat)

## Privacy and troubleshooting

- Use a trusted personal computer. The server binds only to `127.0.0.1:4317` and checks the host, origin, request type and browser context. These browser protections cannot isolate other software or users already running on the same machine. Keep the port private. Do not tunnel or publish it.
- The browser edition’s companion stores a host identifier, saved registrations and OAuth credentials at `~/.config/headquarters/session.json`. Treat it as a password. On Unix the directory and file are owner-only (`0700` and `0600`). On Windows keep the user profile private. Never share, synchronize or include the file in an archive. If the file is unreadable or unsafe, sign-in is disabled while the local planner stays available.
- If the page still offers **Set up ChatGPT**, reopen the exact local address with the companion running. A hosted page cannot control this server. If sign-in expires or opens in a different tab, start again in the original browser. Allow temporary session storage and use a current browser. Keep the companion running through the callback.
- A key or plan can remain visible locally until its next request reports revocation. If the active account changes, review the account in Connections and choose it again. Headquarters can renew a session while checking the model list. It never retries a submitted generation automatically. Check plan usage before retrying. Stopping a request cannot undo processing that already happened upstream.

## Verification

From a source checkout, run `node --test companion/test/*.test.mjs` for offline protocol, token, browser-adapter and loopback tests. After building, the optional browser test needs the development dependencies and Chromium. On macOS or Linux, use the installed browser path in this command.

```sh
HQ_DIST_SMOKE=1 CHROMIUM_PATH=/path/to/chromium node --test companion/test/chromium.smoke.mjs
```

Tests use synthetic accounts, a local signing key, a temporary directory, a simulated loopback Ollama service and stubbed model replies. They do not establish real plan eligibility, provider availability or successful billing. Those depend on the provider’s live approval screens.

[OpenAI overview](https://developers.openai.com/siwc/token-sharing-open-source) · [Registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [Account sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) · [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) · [Preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

[OpenRouter OAuth](https://openrouter.ai/docs/guides/overview/auth/oauth) · [Free routing](https://openrouter.ai/docs/guides/routing/routers/free-router) · [Routing policies](https://openrouter.ai/docs/guides/routing/provider-selection) · [Provider logging](https://openrouter.ai/docs/guides/privacy/provider-logging)
