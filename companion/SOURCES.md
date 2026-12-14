# Direct Google and Microsoft sign-in

On macOS you can use **Connections → Connect mail and calendars** with accounts added in System Settings. For iCloud Drive, Google Drive for desktop or OneDrive, use **Connect a Drive folder** with a folder visible in Finder. These options work independently of registration.

To sign in directly through a provider's browser page, the downloaded edition needs an OAuth desktop app registration. This private build ships without Google or Microsoft client credentials. The private website cannot use a local companion. Configure the providers you intend to use on each installation. Never enter an email password, refresh token or AI key in a setup file.

## Register the app

### Google

1. In a Google Cloud project you control, enable Gmail API, Google Calendar API and Google Drive API for your intended services.
2. Configure the consent screen and audience. For a testing project, include the Google accounts that can test it. Google restricts Gmail and Drive scopes, may require verification for wider distribution, and may limit testing refresh tokens to seven days.
3. Create an OAuth client with application type **Desktop app**. Keep its client ID and desktop client secret private. Headquarters uses the installed-app loopback redirect `http://127.0.0.1:4317/sources/google/callback`.
4. Configure read scopes for the services you intend to use. The Google scopes below start with `https://www.googleapis.com/auth/`.

[Google installed-app OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app)

### Microsoft

1. In a Microsoft Entra app registration, choose accounts in any organizational directory and personal Microsoft accounts, subject to your tenant's policies. The companion uses the Microsoft identity platform `common` endpoint.
2. Configure a public **Mobile and desktop applications** client. Register exactly `http://127.0.0.1:4317/sources/microsoft/callback` as a public-client redirect. If the portal does not accept the loopback IP in its visual editor, use Microsoft's documented application manifest option for loopback addresses. Leave implicit grant and password flows disabled.
3. Enable only the relevant Microsoft Graph **delegated** permissions below. Your tenant may require administrator approval. Copy the application client ID. No client secret is needed.

[Microsoft redirect restrictions](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url) · [Authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

| Access | Google | Microsoft Graph |
|---|---|---|
| Identify the chosen account and renew it | `userinfo.email`, offline access | `User.Read`, `offline_access` |
| Mail | `gmail.readonly` | `Mail.Read` |
| Calendars | `calendar.readonly` | `Calendars.Read` |
| Drive | `drive.metadata.readonly` | `Files.Read` |

Microsoft's delegated file scope permits reading file contents. Headquarters requests only metadata from the Drive endpoints. The companion never requests write, delete or send permissions. Each connection requests identity, renewal and only the services selected at sign-in.

## Configure this installation

Quit Headquarters. Create a UTF-8 plain text file named `sources.json` in the private directory for your edition. Keep the file outside the downloaded application and repository.

- Mac app — `~/Library/Application Support/Headquarters/Provider/`
- Portable and other downloaded editions — `.config/headquarters/` under your home directory

Use only the provider entries you have registered. Replace the placeholders with your own app registration values. On macOS and Linux the directory must be owned by your user with mode `0700` and the file with mode `0600`. On Windows keep the folder private to your user profile. Symlinks, extra fields, invalid JSON, insecure Unix permissions and unrecognized providers prevent sign-in.

```json
{
  "google": {
    "clientId": "<desktop client ID>.apps.googleusercontent.com",
    "clientSecret": "<desktop client secret>"
  },
  "microsoft": {
    "clientId": "<application client ID in UUID format>"
  }
}
```

Restart Headquarters. Under **Connections** or during setup, select the sign-in option, choose the services to sync, check the provider and account in the browser and approve access. Return to the original Headquarters window to finish. Cancelling the attempt locally stops the handoff. Changing the selected services later requires disconnecting and connecting again. Reconnecting a session checks the provider's account identifier. A different sign-in cannot replace the original account.

## Data and privacy

- The companion pages through mail available to the account, including junk and deleted mail where supported. It stores up to 20,000 characters of message text per message. Oversized or unsupported messages may have only a snippet or metadata. Attachments are excluded from the local index.
- It expands recurring events on accessible calendars across a rolling interval of about two years before and after today. Drive reads file names, available folder information and modification dates. This is a local working index, unsuitable for archival or recovery.
- Large accounts can take time or reach provider limits and local storage quotas. Keep the app open during the first pass. Syncing does not require an AI provider. The app stores readable source data separately from workspace backups. Use a trusted device with disk encryption.
- The companion authenticates browser responses with state and PKCE. The app's own single-use polling secret completes sign-in. For a new account the companion waits for its first sync request before saving renewable access. If setup is interrupted earlier, only an encrypted, salted identifier remains to check the next sign-in. The companion checks the identity with each new access token. It stores renewable grants and connection metadata in an authenticated, encrypted `sources-session.json` separate from AI credentials. It holds access tokens in memory.
- On a Mac the encryption key is stored in the login keychain as a generic password under `app.headquarters.daybook.sources`. If key access is denied or the file is damaged, the companion stops reading the affected registry. On other platforms the separate `sources-*.key` file lives beside the encrypted file. Anyone able to read that directory can use both. Protect the entire directory as a password. Never share, sync, commit or bundle it.
- Disconnecting removes the local connection and its cached data. The provider may remember the OAuth consent. To revoke that grant, remove the registered app in the account's Google or Microsoft permissions settings. Data you separately copied into workspace records remains there.
