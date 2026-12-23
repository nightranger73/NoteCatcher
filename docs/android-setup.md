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
# Initialize native Android Gradle project (once)
pnpm --filter @notecatcher/app tauri android init

# Run on an emulator or USB-connected device
pnpm --filter @notecatcher/app tauri android dev

# Build release APK
pnpm --filter @notecatcher/app tauri android build --apk
```

## PDF Export on Android
On Android, clicking **PDF** triggers the native WebView print pipeline (`PrintManager`), which includes Android's built-in **Save as PDF** printer.
