#!/usr/bin/env node
/**
 * Patches the generated Tauri v2 Android project after `tauri android init`:
 *  1. MainActivity.kt:
 *     - Handles Android 10-15+ (API 35 enforced edge-to-edge) system bars, display cutouts, and IME insets.
 *     - Handles `notecatcher://pair?t=...` deep-link intents from QR code scans (cold start & warm start).
 *  2. AndroidManifest.xml:
 *     - Sets `android:launchMode="singleTask"` on MainActivity and adds `<intent-filter>` for `notecatcher://pair`.
 *     - Adds `<queries>` for Custom Tabs & HTTPS browser intents (required on Android 11+ for in-app OAuth browser).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID_MAIN = path.join(ROOT, 'apps/app/src-tauri/gen/android/app/src/main');
const JAVA_ROOT = path.join(ANDROID_MAIN, 'java');
const MANIFEST_PATH = path.join(ANDROID_MAIN, 'AndroidManifest.xml');

function findMainActivity(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(full);
      if (found) return found;
    } else if (entry.name === 'MainActivity.kt') {
      return full;
    }
  }
  return null;
}

const mainActivityPath = findMainActivity(JAVA_ROOT);
if (!mainActivityPath) {
  console.error(`MainActivity.kt not found under ${JAVA_ROOT}. Run "tauri android init" first.`);
  process.exit(1);
}

const existing = fs.readFileSync(mainActivityPath, 'utf8');
const pkgMatch = existing.match(/^\s*package\s+([A-Za-z0-9_.]+)/m);
const pkgName = pkgMatch?.[1] ?? 'io.github.nightranger73.notecatcher';

const patchedKt = `package ${pkgName}

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var pendingPairToken: String? = null

  @Suppress("DEPRECATION")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val topBarColor = Color.parseColor("#0f172a")
    val bottomBarColor = Color.parseColor("#020617")
    window.decorView.setBackgroundColor(topBarColor)
    window.statusBarColor = topBarColor
    window.navigationBarColor = bottomBarColor

    // Use light (white) icons on dark system bars
    val insetsController = WindowCompat.getInsetsController(window, window.decorView)
    insetsController.isAppearanceLightStatusBars = false
    insetsController.isAppearanceLightNavigationBars = false

    // Keep WebView safely inside status bar, navigation bar, display cutouts, and soft keyboard (IME)
    val contentView = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
      val insets = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(contentView)

    handlePairingIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handlePairingIntent(intent)
  }

  private fun handlePairingIntent(intent: Intent?) {
    val uri = intent?.data ?: return
    if (uri.scheme == "notecatcher" && uri.host == "pair") {
      val token = uri.getQueryParameter("t")?.trim()
      if (!token.isNullOrEmpty()) {
        pendingPairToken = token
        deliverPendingToken(0)
      }
    }
  }

  private fun findWebView(view: View?): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val found = findWebView(view.getChildAt(i))
        if (found != null) return found
      }
    }
    return null
  }

  private fun deliverPendingToken(attempt: Int) {
    val token = pendingPairToken ?: return
    if (attempt > 20) return
    val webView = findWebView(findViewById(android.R.id.content))
    if (webView == null) {
      mainHandler.postDelayed({ deliverPendingToken(attempt + 1) }, 400)
      return
    }
    val quoted = JSONObject.quote(token)
    val js = "(function(){var t=" + quoted +
      ";if(window.__NC_CONSUMED_PAIR_TOKEN__===t){return 'ok';}" +
      "if(window.__NC_HANDLE_PAIR_TOKEN__){window.__NC_CONSUMED_PAIR_TOKEN__=t;window.__NC_HANDLE_PAIR_TOKEN__(t);return 'ok';}" +
      "window.__NC_PENDING_PAIR_TOKEN__=t;" +
      "window.dispatchEvent(new CustomEvent('notecatcher-pair-token',{detail:t}));return 'queued';})();"
    webView.evaluateJavascript(js) { result ->
      if (result != null && result.contains("ok")) {
        pendingPairToken = null
      } else {
        mainHandler.postDelayed({ deliverPendingToken(attempt + 1) }, 500)
      }
    }
  }
}
`;

fs.writeFileSync(mainActivityPath, patchedKt, 'utf8');
console.log(`Patched Android MainActivity in ${path.relative(ROOT, mainActivityPath)}`);

if (fs.existsSync(MANIFEST_PATH)) {
  let manifest = fs.readFileSync(MANIFEST_PATH, 'utf8');

  // Ensure Custom Tabs & HTTPS browser <queries> exist for Android 11+ in-app OAuth
  if (!manifest.includes('CustomTabsService')) {
    const queriesBlock = `    <queries>
        <intent>
            <action android:name="android.support.customtabs.action.CustomTabsService" />
        </intent>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:scheme="https" />
        </intent>
    </queries>
`;
    manifest = manifest.replace('<application', `${queriesBlock}    <application`);
  }

  // Ensure MainActivity uses singleTask so QR deep links reuse the running app
  if (!manifest.includes('android:launchMode=')) {
    manifest = manifest.replace(
      'android:name=".MainActivity"',
      'android:name=".MainActivity"\n            android:launchMode="singleTask"',
    );
  }

  // Register notecatcher://pair deep link for QR scanning with native camera apps
  if (!manifest.includes('android:scheme="notecatcher"')) {
    const deepLinkFilter = `            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="notecatcher" android:host="pair" />
            </intent-filter>
        </activity>`;
    manifest = manifest.replace('</activity>', deepLinkFilter);
  }

  fs.writeFileSync(MANIFEST_PATH, manifest, 'utf8');
  console.log(`Patched AndroidManifest.xml with CustomTabs queries & notecatcher://pair deep link`);
}
