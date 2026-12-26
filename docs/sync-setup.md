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

