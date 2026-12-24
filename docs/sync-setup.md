# Encrypted Sync Setup (No MFA Required)

NoteCatcher encrypts **all note contents, titles, folder names, and images** locally with **PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM** before anything leaves your device. Only opaque `.enc` files and `vault-header.json` are stored remotely.

You can choose any of **3 sync backends** in **Settings -> Encrypted Cloud Sync** (both in the Linux/Windows/Android app and in the Firefox/Chrome extension):

---

## Option 1: WebDAV (Recommended — Zero MFA, Zero Developer Console)

Works with any standard WebDAV service — including free tiers and self-hosted servers:
- **Nextcloud** (self-hosted or free providers such as Disroot / Tab.digital / Woelkli):
  - URL: `https://<your-nextcloud>/remote.php/dav/files/<username>`
  - Username & Password (or Nextcloud App Password)
- **Koofr** (free 10 GB plan):
  - URL: `https://app.koofr.net/dav/Koofr`
  - Username (email) & Koofr App Password
- **Infomaniak kDrive / pCloud / Home NAS (Synology, TrueNAS, rclone serve webdav)**:
  - Use your provider's standard WebDAV endpoint URL, username, and password.

### Setup Steps
1. Open **Settings -> Encrypted Cloud Sync -> WebDAV (No MFA)**.
2. Enter your **WebDAV Server URL**, **Username**, and **Password**.
3. Enter your **Master Password** (min. 8 characters) and click **Unlock / Create**.
4. Repeat on your other devices (Linux, Windows, Android, or browser extension) using the same WebDAV credentials and Master Password.

---

## Option 2: Private GitHub Repository (Free Unlimited Storage)

Uses a private repository on GitHub to store your encrypted `.enc` vault blobs.

### Setup Steps
1. Create a new **Private** repository on GitHub (e.g. `nightranger73/notecatcher-vault`), initialized with a README (or default `main` branch).
2. Create a **Fine-grained Personal Access Token** at GitHub **Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens**:
   - Repository access: **Only select repositories** -> pick your `notecatcher-vault` repo.
   - Repository permissions: **Contents -> Read and write**.
3. In NoteCatcher **Settings -> Encrypted Cloud Sync -> GitHub Repo**, enter:
   - Private Repository: `your-username/notecatcher-vault`
   - Branch: `main`
   - Personal Access Token: `github_pat_...`
4. Enter your **Master Password** and click **Unlock / Create**.

---

## Option 3: Google Drive (Optional OAuth 2.0 PKCE)

If you prefer Google Drive and already have a Google Cloud OAuth Client ID, see [google-drive-setup.md](./google-drive-setup.md).
