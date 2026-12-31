import type { VaultTreeState } from '@notecatcher/core';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  utf8ToBytes,
  type VaultSession,
} from '@notecatcher/crypto';
import {
  DEFAULT_DROPBOX_APP_KEY,
  DropboxVaultTransport,
  EncryptedCloudSyncEngine,
  defaultHttpFetcher,
  exchangeDropboxAuthCode,
  refreshDropboxAccessToken,
  startDropboxPkceAuth,
  type DropboxPkceSession,
  type DropboxTokens,
  type HttpFetcher,
  type SyncLocalAdapter,
  type SyncReport,
  type SyncState,
} from '@notecatcher/sync';
import { isTauriRuntime, type LocalVaultStorage } from './vaultStorage.ts';

const BUILTIN_DROPBOX_APP_KEY =
  (import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined)?.trim() || DEFAULT_DROPBOX_APP_KEY;

const APP_KEY_STORAGE = 'nc:dropbox:appKey:v1';
const TOKENS_STORAGE = 'nc:dropbox:tokens:v1';
const PKCE_STORAGE = 'nc:dropbox:pkce:v1';
const SYNC_STATE_STORAGE = 'nc:dropbox:state:v1';
const SESSION_CACHE_STORAGE = 'nc:dropbox:session:v1';
const PAIRING_TOKEN_PREFIX = 'ncpair1:';

interface DevicePairingPayload {
  v: 1;
  appKey: string;
  refreshToken: string;
}

interface CachedVaultKey {
  vaultId: string;
  vaultRoot: string;
  rawDekB64: string;
}

interface NativeHttpResponse {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
}

function isAndroidRuntime(): boolean {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
}

async function fetchWithTimeout(req: Parameters<HttpFetcher>[0], timeoutMs = 20_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let fetchBody: BodyInit | undefined;
    if (typeof req.body === 'string') {
      fetchBody = req.body;
    } else if (req.body instanceof Uint8Array) {
      fetchBody = req.body.buffer.slice(
        req.body.byteOffset,
        req.body.byteOffset + req.body.byteLength,
      ) as ArrayBuffer;
    }
    const resp = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: fetchBody,
      signal: controller.signal,
    });
    const buf = new Uint8Array(await resp.arrayBuffer());
    const headers: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return {
      status: resp.status,
      ok: resp.ok,
      headers,
      bytes: buf,
      text: () => new TextDecoder().decode(buf),
      json: <T,>() => JSON.parse(new TextDecoder().decode(buf)) as T,
    };
  } finally {
    clearTimeout(timer);
  }
}

const tauriNativeHttpFetcher: HttpFetcher = async (req) => {
  if (!isTauriRuntime()) {
    return defaultHttpFetcher(req);
  }

  // On Android, prefer Chromium WebView's native fetch first for Dropbox API v2 (full CORS)
  // so system proxies/VPNs/certs work cleanly, falling back to Rust native_http_request.
  if (isAndroidRuntime()) {
    try {
      return await fetchWithTimeout(req, 20_000);
    } catch {
      // Fall through to Rust native_http_request (now using webpki-root-certs)
    }
  }

  const { invoke } = await import('@tauri-apps/api/core');
  let bodyBase64: string | undefined;
  if (typeof req.body === 'string') {
    bodyBase64 = bytesToBase64(utf8ToBytes(req.body));
  } else if (req.body instanceof Uint8Array) {
    bodyBase64 = bytesToBase64(req.body);
  }

  const invokePromise = invoke<NativeHttpResponse>('native_http_request', {
    req: {
      method: req.method,
      url: req.url,
      headers: req.headers ?? {},
      bodyBase64,
    },
  });

  const timeoutPromise = new Promise<never>((_resolve, reject) =>
    setTimeout(() => reject(new Error('Network request timed out (25s)')), 25_000),
  );

  const resp = await Promise.race([invokePromise, timeoutPromise]);

  const bytes = base64ToBytes(resp.bodyBase64);
  return {
    status: resp.status,
    ok: resp.status >= 200 && resp.status < 300,
    headers: resp.headers,
    bytes,
    text: () => new TextDecoder().decode(bytes),
    json: <T,>() => JSON.parse(new TextDecoder().decode(bytes)) as T,
  };
};

export class CloudSyncController {
  private customAppKey = '';
  private tokens: DropboxTokens | null = null;
  private pendingPkce: DropboxPkceSession | null = null;
  private session: VaultSession | null = null;
  private vaultRoot: string | null = null;
  private syncState: SyncState | null = null;

  constructor() {
    this.customAppKey = localStorage.getItem(APP_KEY_STORAGE) ?? '';

    const rawTokens = localStorage.getItem(TOKENS_STORAGE);
    if (rawTokens) {
      try {
        this.tokens = JSON.parse(rawTokens) as DropboxTokens;
      } catch {
        this.tokens = null;
      }
    }

    const rawPkce = localStorage.getItem(PKCE_STORAGE);
    if (rawPkce) {
      try {
        const parsed = JSON.parse(rawPkce) as DropboxPkceSession;
        if (parsed?.codeVerifier && parsed?.authUrl) {
          this.pendingPkce = parsed;
        }
      } catch {
        this.pendingPkce = null;
      }
    }

    const rawState = localStorage.getItem(SYNC_STATE_STORAGE);
    if (rawState) {
      try {
        this.syncState = JSON.parse(rawState) as SyncState;
        this.vaultRoot = this.syncState.vaultRoot || null;
      } catch {
        this.syncState = null;
      }
    }
  }

  hasBuiltInAppKey(): boolean {
    return Boolean(BUILTIN_DROPBOX_APP_KEY);
  }

  getAppKey(): string {
    return this.customAppKey.trim() || BUILTIN_DROPBOX_APP_KEY;
  }

  getCustomAppKey(): string {
    return this.customAppKey;
  }

  setCustomAppKey(key: string): void {
    this.customAppKey = key.trim();
    if (this.customAppKey) {
      localStorage.setItem(APP_KEY_STORAGE, this.customAppKey);
    } else {
      localStorage.removeItem(APP_KEY_STORAGE);
    }
  }

  isAuthorized(): boolean {
    return Boolean(this.tokens?.refreshToken);
  }

  isAwaitingCode(): boolean {
    return Boolean(this.pendingPkce);
  }

  getPendingAuthUrl(): string | null {
    return this.pendingPkce?.authUrl ?? null;
  }

  async restoreSavedSession(): Promise<boolean> {
    if (this.session) return true;
    if (!this.tokens?.refreshToken) return false;
    const raw = localStorage.getItem(SESSION_CACHE_STORAGE);
    if (!raw) return false;
    try {
      const cached = JSON.parse(raw) as CachedVaultKey;
      const rawDek = base64ToBytes(cached.rawDekB64);
      const dek = await globalThis.crypto.subtle.importKey(
        'raw',
        rawDek,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt'],
      );
      this.session = { vaultId: cached.vaultId, dek };
      this.vaultRoot = cached.vaultRoot;
      return true;
    } catch {
      localStorage.removeItem(SESSION_CACHE_STORAGE);
      return false;
    }
  }

  private async persistSession(session: VaultSession, vaultRoot: string): Promise<void> {
    try {
      const exported = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', session.dek));
      const cached: CachedVaultKey = {
        vaultId: session.vaultId,
        vaultRoot,
        rawDekB64: bytesToBase64(exported),
      };
      localStorage.setItem(SESSION_CACHE_STORAGE, JSON.stringify(cached));
    } catch {
      // Ignore if crypto key export is unavailable
    }
  }

  isUnlocked(): boolean {
    return Boolean(this.session && this.vaultRoot !== null);
  }

  getLastSyncedAt(): string | null {
    return this.syncState?.lastSyncedAt ?? null;
  }

  /**
   * Step 1 of Joplin-style Dropbox auth: opens the Dropbox web authorization page.
   */
  async beginAuthorization(): Promise<string> {
    const appKey = this.getAppKey();
    if (!appKey) {
      throw new Error('Dropbox App Key is not configured yet (see docs/sync-setup.md)');
    }
    const pkce = await startDropboxPkceAuth(appKey);
    this.pendingPkce = pkce;
    localStorage.setItem(PKCE_STORAGE, JSON.stringify(pkce));

    if (isTauriRuntime()) {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
      if (isAndroid) {
        try {
          await openUrl(pkce.authUrl, 'inAppBrowser');
        } catch {
          await openUrl(pkce.authUrl);
        }
      } else {
        await openUrl(pkce.authUrl);
      }
    } else {
      window.open(pkce.authUrl, '_blank', 'noopener,noreferrer');
    }

    return pkce.authUrl;
  }

  /**
   * Step 2 of Joplin-style Dropbox auth: exchanges the pasted code for a permanent refresh token.
   */
  async completeAuthorization(code: string): Promise<void> {
    if (!this.pendingPkce) {
      throw new Error('Click "Connect to Dropbox" first to start authorization');
    }
    const appKey = this.getAppKey();
    const tokens = await exchangeDropboxAuthCode({
      appKey,
      code,
      codeVerifier: this.pendingPkce.codeVerifier,
      fetcher: tauriNativeHttpFetcher,
    });
    this.tokens = tokens;
    this.pendingPkce = null;
    localStorage.removeItem(PKCE_STORAGE);
    localStorage.setItem(TOKENS_STORAGE, JSON.stringify(tokens));
  }

  /**
   * Exports a compact pairing token so another device (e.g. Android tablet) can connect
   * to the same Dropbox vault without opening a mobile browser OAuth flow.
   */
  exportPairingToken(): string {
    if (!this.tokens?.refreshToken) {
      throw new Error('Connect to Dropbox first');
    }
    const payload: DevicePairingPayload = {
      v: 1,
      appKey: this.getAppKey(),
      refreshToken: this.tokens.refreshToken,
    };
    const b64 = bytesToBase64(utf8ToBytes(JSON.stringify(payload)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return `${PAIRING_TOKEN_PREFIX}${b64}`;
  }

  /**
   * Exports a deep-link pairing URI suitable for QR code scanning on Android/smartphones.
   */
  exportPairingQrUri(): string {
    return `notecatcher://pair?t=${encodeURIComponent(this.exportPairingToken())}`;
  }

  /**
   * Imports a pairing token (raw `ncpair1:...` or scanned `notecatcher://pair?t=ncpair1:...` URI)
   * exported from another NoteCatcher device and verifies it with Dropbox.
   */
  async importPairingToken(rawToken: string): Promise<void> {
    let extracted = rawToken.trim();
    if (/^notecatcher:\/\/pair/i.test(extracted)) {
      try {
        const parsedUrl = new URL(extracted);
        extracted = parsedUrl.searchParams.get('t') ?? extracted;
      } catch {
        // Fall through to prefix match
      }
    }
    const cleaned = extracted.trim().replace(/\s+/g, '');
    if (!cleaned.startsWith(PAIRING_TOKEN_PREFIX)) {
      throw new Error('Invalid pairing token (must start with ncpair1:)');
    }
    let payload: DevicePairingPayload;
    try {
      const b64url = cleaned.slice(PAIRING_TOKEN_PREFIX.length);
      const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      payload = JSON.parse(bytesToUtf8(base64ToBytes(padded))) as DevicePairingPayload;
    } catch {
      throw new Error('Malformed pairing token');
    }
    if (payload?.v !== 1 || !payload.appKey?.trim() || !payload.refreshToken?.trim()) {
      throw new Error('Incomplete pairing token');
    }

    const appKey = payload.appKey.trim();
    const refreshed = await refreshDropboxAccessToken({
      appKey,
      refreshToken: payload.refreshToken.trim(),
      fetcher: tauriNativeHttpFetcher,
    });

    if (appKey !== BUILTIN_DROPBOX_APP_KEY) {
      this.setCustomAppKey(appKey);
    } else {
      this.setCustomAppKey('');
    }
    this.tokens = refreshed;
    this.pendingPkce = null;
    localStorage.removeItem(PKCE_STORAGE);
    localStorage.setItem(TOKENS_STORAGE, JSON.stringify(refreshed));
  }

  disconnect(): void {
    this.tokens = null;
    this.pendingPkce = null;
    this.session = null;
    this.vaultRoot = null;
    this.syncState = null;
    localStorage.removeItem(TOKENS_STORAGE);
    localStorage.removeItem(PKCE_STORAGE);
    localStorage.removeItem(SYNC_STATE_STORAGE);
    localStorage.removeItem(SESSION_CACHE_STORAGE);
  }

  private async getValidAccessToken(): Promise<string> {
    if (!this.tokens) {
      throw new Error('Not connected to Dropbox');
    }
    if (Date.now() < this.tokens.expiresAt) {
      return this.tokens.accessToken;
    }
    const refreshed = await refreshDropboxAccessToken({
      appKey: this.getAppKey(),
      refreshToken: this.tokens.refreshToken,
      fetcher: tauriNativeHttpFetcher,
    });
    this.tokens = refreshed;
    localStorage.setItem(TOKENS_STORAGE, JSON.stringify(refreshed));
    return refreshed.accessToken;
  }

  private createEngine(): EncryptedCloudSyncEngine {
    const transport = new DropboxVaultTransport({
      getAccessToken: () => this.getValidAccessToken(),
      fetcher: tauriNativeHttpFetcher,
    });
    return new EncryptedCloudSyncEngine(transport);
  }

  async unlockOrCreateVault(password: string): Promise<{ created: boolean }> {
    const engine = this.createEngine();
    const res = await engine.initOrUnlockRemoteVault(password);
    this.session = res.session;
    this.vaultRoot = res.vaultRoot;
    await this.persistSession(res.session, res.vaultRoot);
    if (!this.syncState || this.syncState.vaultId !== res.session.vaultId) {
      this.syncState = {
        vaultId: res.session.vaultId,
        vaultRoot: res.vaultRoot,
        fileMap: {},
      };
      localStorage.setItem(SYNC_STATE_STORAGE, JSON.stringify(this.syncState));
    }
    return { created: res.created };
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    if (this.vaultRoot === null) throw new Error('Remote vault is not initialized');
    const engine = this.createEngine();
    const rotated = await engine.rotateRemotePassword(
      this.vaultRoot,
      currentPassword,
      newPassword,
    );
    this.session = rotated.session;
    await this.persistSession(rotated.session, this.vaultRoot);
  }

  async syncNow(storage: LocalVaultStorage): Promise<{ report: SyncReport; mergedTree: VaultTreeState }> {
    if (!this.session || this.vaultRoot === null) {
      throw new Error('Unlock your Dropbox vault with your Master Password first');
    }

    const engine = this.createEngine();
    const localAdapter: SyncLocalAdapter = {
      loadTree: () => storage.loadTree(),
      saveTree: (tree) => storage.saveTree(tree),
      readNote: (tree, noteId) => storage.readNoteBody(tree, noteId),
      writeNote: (tree, doc) => storage.writeNote(tree, doc),
      deleteNote: (tree, noteId) => storage.deleteNoteFile(noteId, tree),
      readAsset: (filename) => storage.readAssetBytes(filename),
      writeAsset: async (filename, bytes) => {
        const ext = filename.split('.').pop()?.toLowerCase() ?? 'png';
        const mime =
          ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'webp'
              ? 'image/webp'
              : ext === 'gif'
                ? 'image/gif'
                : ext === 'svg'
                  ? 'image/svg+xml'
                  : 'image/png';
        await storage.saveAssetBytes(bytes, mime);
      },
      deleteAsset: (filename) => storage.deleteAssetFile(filename),
    };

    const currentState: SyncState = this.syncState ?? {
      vaultId: this.session.vaultId,
      vaultRoot: this.vaultRoot,
      fileMap: {},
    };

    const result = await engine.syncVault({
      session: this.session,
      local: localAdapter,
      state: currentState,
      deviceName: navigator.platform || 'NoteCatcher',
    });

    this.syncState = result.state;
    localStorage.setItem(SYNC_STATE_STORAGE, JSON.stringify(result.state));
    return { report: result.report, mergedTree: result.mergedTree };
  }
}
