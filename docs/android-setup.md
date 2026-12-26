# Android Build Guide (Tauri v2)

`apps/app` is preconfigured with `tauri::mobile_entry_point`, a responsive touch-friendly layout, and `crate-type = ["staticlib", "cdylib", "rlib"]` for **Tauri v2 Android**.

## Prerequisites
1. Install **Android Studio** (or Android Command-Line Tools) with:
   - Android SDK Platform (API 34+)
   - Android NDK (r26+)
   - Android SDK Build-Tools
2. Export environment variables:
   ```bash
   export ANDROID_HOME="$HOME/Android/Sdk"
   export NDK_HOME="$ANDROID_HOME/ndk/<version>"
   ```
3. Install Rust Android targets:
   ```bash
   rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
   ```

## Initialize & Build APK / AAB
```bash
# Initialize native Android Gradle project (once) and apply system-bar safe-area insets
pnpm --filter @notecatcher/app tauri android init
node scripts/patch-android-insets.mjs

# Run on an emulator or USB-connected device
pnpm --filter @notecatcher/app tauri android dev

# Build release APK
pnpm --filter @notecatcher/app tauri android build --apk
```

## APK Signing in GitHub Actions
Android rejects unsigned APKs (`INSTALL_PARSE_FAILED_NO_CERTIFICATES`). The CI workflow (`.github/workflows/ci-release.yml`) automatically runs `zipalign` + `apksigner` on every built APK:

- **Zero-config default**: if no keystore secrets are configured, CI generates a valid RSA-2048 certificate so the APK installs immediately on Android devices. *(Note: upgrading across builds signed with different ephemeral keys requires uninstalling the previous APK first.)*
- **Persistent release key (recommended for seamless in-place upgrades)**: generate a keystore once locally and add the following GitHub Actions repository secrets:
  ```bash
  keytool -genkeypair -v -keystore notecatcher.jks -storetype PKCS12 \
    -keyalg RSA -keysize 2048 -validity 10000 -alias notecatcher
  base64 -w 0 notecatcher.jks
  ```
  - `ANDROID_KEYSTORE_BASE64` — base64 output of `notecatcher.jks`
  - `ANDROID_KEYSTORE_PASSWORD` — keystore password
  - `ANDROID_KEY_ALIAS` — key alias (e.g. `notecatcher`)
  - `ANDROID_KEY_PASSWORD` — key password

## PDF Export on Android
On Android, clicking **PDF** triggers the native WebView print pipeline (`PrintManager`), which includes Android's built-in **Save as PDF** printer.
