# NoteCatcher

A **local-first**, cross-platform note-taking application with a hierarchical **tree structure**, standard **Markdown (`.md`)** files, live editor & preview, **PDF export**, **end-to-end encrypted (AES-256-GCM) Google Drive sync**, and a **Web Clipper** extension for **Firefox** and **Chrome** that captures full pages or selections complete with images.

Repository: [https://github.com/nightranger73/NoteCatcher](https://github.com/nightranger73/NoteCatcher)

## Key Features
- **Cross-platform**: Linux, Windows, and Android from a single **Tauri v2** + React + TypeScript codebase.
- **Tree-structured Markdown vault**: notes are stored locally as standard `.md` files with YAML frontmatter and local image assets (`assets/<sha256>.<ext>`).
- **Rich Markdown Editor & Live Preview**: CodeMirror 6 with syntax highlighting, formatting toolbar, split view, and drag-and-drop / clipboard image pasting.
- **PDF Export**: export a single note or an entire folder branch (with an automatic Table of Contents) to PDF.
- **Zero-Knowledge Encrypted Sync (No MFA Required)**: notes, titles, folder hierarchy, and images are encrypted locally with **PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM** envelope encryption before uploading to **WebDAV** (Nextcloud, Koofr, NAS — zero MFA!), a **private GitHub repository**, or **Google Drive** (`drive.file` scope).
- **Firefox & Chrome Web Clipper**: capture clean articles (`@mozilla/readability`), full pages, current text selections, or DOM blocks via an interactive visual picker — with automatic image download and delivery either to the running desktop app or directly encrypted to Google Drive.
- **Internationalization (i18n)**: English default UI with external JSON locale files for **Italian (`it`)**, **French (`fr`)**, **German (`de`)**, **Spanish (`es`)**, **Portuguese (`pt`)**, **Chinese (`zh`)**, and **Korean (`ko`)**.

## Monorepo Structure

```text
NoteCatcher/
├── packages/
│   ├── core/            # Tree model, .md + YAML frontmatter, asset manager, full-text search
│   ├── crypto/          # E2EE envelope encryption (PBKDF2-SHA256 + AES-256-GCM)
│   ├── i18n/            # External JSON locale files (en, it, fr, de, es, pt, zh, ko)
│   ├── sync-gdrive/     # OAuth 2.0 PKCE + Google Drive API v3 + incremental sync & conflicts
│   └── clipper-core/    # Readability + Turndown (GFM) + image extraction & rewriting
├── apps/
│   ├── app/             # Tauri v2 app (Linux, Windows, Android) + React + CodeMirror 6
│   └── extension/       # WebExtension (WXT) for Chrome and Firefox
├── packaging/
│   └── arch/            # Arch Linux PKGBUILD (notecatcher-git) & .desktop entry
└── docs/
    ├── google-drive-setup.md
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

## Installing the Browser Extension (Local / Unpacked)
- **Chrome / Chromium / Edge / Brave**: open `chrome://extensions`, enable *Developer mode*, click *Load unpacked*, and select `apps/extension/.output/chrome-mv3`.
- **Firefox**: open `about:debugging#/runtime/this-firefox`, click *Load Temporary Add-on*, and select `apps/extension/.output/firefox-mv2/manifest.json` (or build a zip archive with `pnpm --filter @notecatcher/extension zip:firefox`).

## Arch Linux (`PKGBUILD`)
A VCS `PKGBUILD` is included in [packaging/arch/PKGBUILD](./packaging/arch/PKGBUILD). It builds `notecatcher-git` directly from `https://github.com/nightranger73/NoteCatcher.git`, generates a monotonic `pkgver` from Git tags plus commit count (`<tag>.r<commits>.g<hash>`, e.g. `0.1.0.r12.g1a2b3c4`), and installs:
- `/usr/bin/notecatcher` and desktop launcher + icons,
- external locale JSON files in `/usr/share/notecatcher/locales/`,
- unpacked Chrome and Firefox extensions in `/usr/share/notecatcher/extensions/`.

```bash
cd packaging/arch
makepkg -si
```

> Release tagging tip: create annotated Git tags such as `v0.1.0` (`git tag -a v0.1.0 -m "Release 0.1.0" && git push --tags`) so `pkgver()` produces `0.1.0.r0.g<hash>`, `0.1.0.r1.g<hash>`, and so on.

## Localization (`packages/i18n/locales/`)
All UI strings live in standalone external JSON files under `packages/i18n/locales/`:
- `en.json` (English — default)
- `it.json` (Italian)
- `fr.json` (French)
- `de.json` (German)
- `es.json` (Spanish)
- `pt.json` (Portuguese)
- `zh.json` (Chinese)
- `ko.json` (Korean)

Switch languages at runtime from **Settings -> Language** in both the app and the browser extension. During app builds, the external JSON files are copied to `dist/locales/` and fetched dynamically at runtime.

## Encrypted Cloud Sync & Android Builds
- Zero-MFA sync setup (**WebDAV** / **Private GitHub Repo** / Google Drive): see [docs/sync-setup.md](./docs/sync-setup.md).
- Google Cloud OAuth setup (optional): see [docs/google-drive-setup.md](./docs/google-drive-setup.md).
- Android APK/AAB build instructions: see [docs/android-setup.md](./docs/android-setup.md).

## License
[GNU General Public License v3.0 (GPL-3.0)](./LICENSE) © 2026 nightranger73
