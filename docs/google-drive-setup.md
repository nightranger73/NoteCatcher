# Google Drive OAuth Setup (Free Personal Use)

To sync end-to-end encrypted notes across Linux, Windows, Android, and the Firefox/Chrome extensions via Google Drive, create a personal OAuth client in Google Cloud Console.

## 1. Create a Google Cloud Project
1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Create a new project (e.g., `NoteCatcher Personal`).
3. Go to **APIs & Services -> Library**, search for **Google Drive API**, and click **Enable**.

## 2. Configure the OAuth Consent Screen
1. Open **APIs & Services -> OAuth consent screen** (or *Google Auth Platform*).
2. Choose **External** and enter:
   - App name: `NoteCatcher`
   - Support email & developer contact email: your Google email.
3. Under **Scopes**, add only:
   - `https://www.googleapis.com/auth/drive.file`
   *(Grants NoteCatcher access strictly to its own `NoteCatcher_Vault/` folder and `.enc` files created by the app, without access to any other files in your Drive.)*
4. Under **Test users**, add your own Google account email.
   *(While in Testing mode, personal use is free and does not require Google's public app verification.)*

## 3. Create OAuth Client IDs (PKCE)
NoteCatcher uses **OAuth 2.0 with PKCE**, so no `client_secret` needs to be embedded in mobile apps or browser extensions:

- **Desktop (Linux / Windows)**:
  - Create credentials -> **OAuth client ID** -> **Desktop app**.
  - Automatically supports loopback redirects on `http://127.0.0.1:<port>/callback`.
- **Android**:
  - Create credentials -> **OAuth client ID** -> **Android** (package name `io.github.nightranger73.notecatcher` and your signing key SHA-1 fingerprint).
- **Firefox / Chrome Extension**:
  - Uses `browser.identity.launchWebAuthFlow` with a **Web application** OAuth Client ID authorizing the redirect URI shown in the extension settings (`https://<extension-id>.chromiumapp.org/` or Firefox's `browser.identity.getRedirectURL()`).

## 4. Connect NoteCatcher
1. Open **Settings -> Google Drive Sync** in NoteCatcher (or in the browser extension settings).
2. Paste your **Google OAuth Client ID**.
3. Sign in with Google and set your **Master Password** to encrypt the vault (`PBKDF2-HMAC-SHA256` + `AES-256-GCM`).
4. On any other device, sign in with the same Google account and enter the same Master Password to unlock and sync your notes, tree hierarchy, and images.
