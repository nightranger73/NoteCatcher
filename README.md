# NoteCatcher

A multi-platform, hierarchical note-taking application — a lighter alternative to Joplin and Obsidian with encrypted note synchronization and browser extensions.

<img width="1920" height="1200" alt="Schermata_20261226_123148" src="https://github.com/user-attachments/assets/7c4319e5-2398-4047-8e2d-312917c7e63c" />

Built for Linux, Windows, and Android, NoteCatcher stores your notes in a tree of standard **Markdown (`.md`)** files with a live editor & preview, **PDF export**, **end-to-end encrypted (AES-256-GCM) Dropbox Sync**, and a **Web Clipper** extension for **Firefox** and **Chrome** that captures full pages or selections complete with images and it sync notes through encrypted storage on DropBox.

Repository: [https://github.com/nightranger73/NoteCatcher](https://github.com/nightranger73/NoteCatcher)

<img width="1410" height="978" alt="Schermata_20261226_121712" src="https://github.com/user-attachments/assets/ddaa629f-2d77-4906-9866-53249277cc9f" />

## Key Features
- **Cross-platform**: Linux, Windows, and Android from a single **Tauri v2** + React + TypeScript codebase.
- **Tree-structured Markdown vault**: notes are stored locally as standard `.md` files with YAML frontmatter and local image assets (`assets/<sha256>.<ext>`).
- **Rich Markdown Editor & Live Preview**: CodeMirror 6 with syntax highlighting, formatting toolbar, split view, and drag-and-drop / clipboard image pasting.
- **PDF Export**: export a single note or an entire folder branch (with an automatic Table of Contents) to PDF.
- **Zero-Knowledge Encrypted Dropbox Sync**: Joplin-style one-click web authorization (OAuth 2.0 PKCE, isolated App Folder `/Apps/NoteCatcher/`) that works identically across PC, Android smartphone, and browser extensions. All notes, titles, folder hierarchy, and images are encrypted locally with **PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM** before upload.
- **Firefox & Chrome Web Clipper**: capture clean articles (`@mozilla/readability`), full pages, current text selections, or DOM blocks via an interactive visual picker — with automatic image download and delivery either to the running desktop app or directly to your encrypted cloud vault.
- **Internationalization (i18n)**: English default UI with external JSON locale files for **Italian (`it`)**, **French (`fr`)**, **German (`de`)**, **Spanish (`es`)**, **Portuguese (`pt`)**, **Chinese (`zh`)**, and **Korean (`ko`)**.

## Monorepo Structure

```text
NoteCatcher/
├── packages/
│   ├── core/            # Tree model, .md + YAML frontmatter, asset manager, full-text search
│   ├── crypto/          # E2EE envelope encryption (PBKDF2-SHA256 + AES-256-GCM)
│   ├── i18n/            # External JSON locale files (en, it, fr, de, es, pt, zh, ko)
│   ├── sync/            # Encrypted Dropbox Sync engine (OAuth 2.0 PKCE + API v2 + AES-256-GCM)
│   └── clipper-core/    # Readability + Turndown (GFM) + image extraction & rewriting
├── apps/
│   ├── app/             # Tauri v2 app (Linux, Windows, Android) + React + CodeMirror 6
│   └── extension/       # WebExtension (WXT) for Chrome and Firefox
├── packaging/
│   └── arch/            # Arch Linux PKGBUILD (notecatcher-git) & .desktop entry
└── docs/
    ├── sync-setup.md
    └── android-setup.md
```

## Quick Start (Development)

```bash
# 1. Install dependencies
pnpm install

# 2. Run typecheck and unit tests across all packages
pnpm typecheck && pnpm test

# 3. Launch the Tauri desktop app (Linux / Windows)
pnpm tauri:dev

# 4. Build the browser extensions
pnpm build:ext:chrome    # -> apps/extension/.output/chrome-mv3
pnpm build:ext:firefox   # -> apps/extension/.output/firefox-mv2
```

## Installing the Browser Extension (Windows & Linux)
Pre-built browser extensions are published on every **GitHub Release** (and as GitHub Actions artifacts `notecatcher-extension-chrome` and `notecatcher-extension-firefox`):

- **Chrome / Edge / Brave / Chromium**:
  - **Option A (`.crx`)**: download `NoteCatcher-WebClipper-<version>-chrome.crx`, open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, and drag & drop the `.crx` file onto the extensions page. *(Note: standard Google Chrome on Windows may disable off-store `.crx` extensions on restart — if that happens, use Option B below.)*
  - **Option B (`.zip` — works on all Chrome versions including Windows)**: download `NoteCatcher-WebClipper-<version>-chrome.zip`, extract it to a permanent folder (e.g. `C:\Users\<you>\NoteCatcher-Extension\`), open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder (or `apps/extension/.output/chrome-mv3` when building locally).
- **Firefox**:
  1. Download `NoteCatcher-WebClipper-<version>-firefox.xpi` from the GitHub Release.
  2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select the `.xpi` file directly (or `apps/extension/.output/firefox-mv2/manifest.json` when building locally). On Firefox Developer Edition / Nightly / LibreWolf with `xpinstall.signatures.required = false`, you can drag and drop the `.xpi` file directly onto Firefox to install it permanently.

## Arch Linux (AUR & `PKGBUILD`)
NoteCatcher is available on the **Arch User Repository (AUR)** as [`notecatcher-git`](https://aur.archlinux.org/packages/notecatcher-git):

```bash
yay -S notecatcher-git
# or
paru -S notecatcher-git
```

The VCS `PKGBUILD` is also included in [packaging/arch/PKGBUILD](./packaging/arch/PKGBUILD). It builds `notecatcher-git` directly from `https://github.com/nightranger73/NoteCatcher.git`, generates a monotonic `pkgver` from the latest Git tag plus total progressive commit count (`<tag>.r<commits>.g<hash>`, e.g. `0.2.6.r42.g1a2b3c4`), and installs:
- `/usr/bin/notecatcher` and desktop launcher + icons,
- external locale JSON files in `/usr/share/notecatcher/locales/`,
- unpacked Chrome and Firefox extensions in `/usr/share/notecatcher/extensions/`.

To build manually from this repository:

```bash
cd packaging/arch
makepkg -si
```

## Localization (`packages/i18n/locales/`)
All UI strings live in standalone external JSON files under `packages/i18n/locales/`:
- `en.json` (English — default)
- `it.json` (Italian), `fr.json` (French), `de.json` (German), `es.json` (Spanish), `pt.json` (Portuguese), `zh.json` (Chinese), `ko.json` (Korean)

Switch languages at runtime from **Settings -> Language** in both the app and the browser extension.

## Dropbox Sync & Android Builds
- Dropbox Sync setup (end-user guide + maintainer App Key): see [docs/sync-setup.md](./docs/sync-setup.md).
- Android APK/AAB build instructions: see [docs/android-setup.md](./docs/android-setup.md).

## License
[GNU General Public License v3.0 (GPL-3.0)](./LICENSE) © 2026 nightranger73
