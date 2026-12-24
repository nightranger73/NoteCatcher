# Dropbox Encrypted Sync Setup (Joplin-Style Web Authorization)

NoteCatcher syncs end-to-end encrypted notes, folders, and images across **Linux, Windows, Android, Chrome, and Firefox** using **Dropbox** (free 2 GB account, isolated inside `/Apps/NoteCatcher/`).

All content is encrypted locally with **PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM** before leaving your device.

---

## For End Users (Zero Technical Setup)
1. Open **NoteCatcher -> Settings -> Dropbox Sync**.
2. Click **Connect to Dropbox** — your browser opens Dropbox's authorization page.
3. Click **Allow**, copy the authorization code displayed by Dropbox, paste it into NoteCatcher, and click **Confirm**.
4. Enter your **Master Password** (min. 8 characters) and click **Unlock / Create**.
5. Repeat on your smartphone or other PC with the same Dropbox account and Master Password — your notes and images stay encrypted and synced everywhere!

---

## For the Maintainer / Self-Hosters (One-Time App Key Setup — 30 Seconds)
To distribute releases where end users never have to enter an App Key:

1. Open [Dropbox App Console](https://www.dropbox.com/developers/apps/create).
2. Choose:
   - **Choose an API**: `Scoped access`
   - **Choose the type of access**: `App folder` (isolates NoteCatcher to `/Apps/NoteCatcher/`)
   - **Name your app**: `NoteCatcher` (or any unique name)
3. Open the **Permissions** tab and check:
   - `files.metadata.read`
   - `files.content.read`
   - `files.content.write`
   - Click **Submit**.
4. Open the **Settings** tab and copy the **App key** *(public PKCE client ID — no App secret is needed!)*.
5. Add that App key as a GitHub repository secret named **`DROPBOX_APP_KEY`** (Settings -> Secrets and variables -> Actions).
   - GitHub Actions automatically injects `VITE_DROPBOX_APP_KEY` into Linux, Windows, Android, Chrome, and Firefox release builds!
   - For local builds, pass `VITE_DROPBOX_APP_KEY=<your_app_key>` (or paste it once in Settings -> *Custom App Key*).
