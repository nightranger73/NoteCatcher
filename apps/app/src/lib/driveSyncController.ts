import type { VaultTreeState } from '@notecatcher/core';
import { base64ToBytes, bytesToBase64, utf8ToBytes, type VaultSession } from '@notecatcher/crypto';
import {
  EncryptedDriveSyncEngine,
  GitHubRepoTransport,
  GoogleDriveApiTransport,
  WebDavTransport,
  buildGoogleAuthUrl,
  defaultHttpFetcher,
  exchangeCodeForTokens,
  generateOAuthState,
  generatePkcePair,
  refreshAccessToken,
  type DriveTransport,
  type HttpFetcher,
  type OAuthTokens,
  type SyncLocalAdapter,
  type SyncReport,
  type SyncState,
} from '@notecatcher/sync-gdrive';
import { isTauriRuntime, type LocalVaultStorage } from './vaultStorage.ts';

export type SyncProvider = 'webdav' | 'github' | 'gdrive';

export interface SyncProviderConfig {
  provider: SyncProvider;
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  githubRepo: string;
  githubBranch: string;
  githubToken: string;
  googleClientId: string;
}

const CONFIG_KEY = 'nc:sync:config:v2';
const TOKENS_KEY = 'nc:gdrive:tokens:v1';
const SYNC_STATE_KEY = 'nc:sync:state:v2';

export const DEFAULT_SYNC_CONFIG: SyncProviderConfig = {
  provider: 'webdav',
  webdavUrl: '',
  webdavUsername: '',
  webdavPassword: '',
  githubRepo: '',
  githubBranch: 'main',
  githubToken: '',
  googleClientId: '',
};

interface OAuthCallbackResult {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  redirectUri: string;
}

interface NativeHttpResponse {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
}

const tauriNativeHttpFetcher: HttpFetcher = async (req) => {
  if (!isTauriRuntime()) {
    return defaultHttpFetcher(req);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  let bodyBase64: string | undefined;
  if (typeof req.body === 'string') {
    bodyBase64 = bytesToBase64(utf8ToBytes(req.body));
  } else if (req.body instanceof Uint8Array) {
    bodyBase64 = bytesToBase64(req.body);
  }

  const resp = await invoke<NativeHttpResponse>('native_http_request', {
    req: {
      method: req.method,
      url: req.url,
      headers: req.headers ?? {},
      bodyBase64,
    },
  });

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

export class DriveSyncController {
  private config: SyncProviderConfig = { ...DEFAULT_SYNC_CONFIG };
  private tokens: OAuthTokens | null = null;
  private session: VaultSession | null = null;
  private folderId: string | null = null;
  private syncState: SyncState | null = null;

  constructor() {
    const rawCfg = localStorage.getItem(CONFIG_KEY);
    if (rawCfg) {
      try {
        this.config = { ...DEFAULT_SYNC_CONFIG, ...(JSON.parse(rawCfg) as Partial<SyncProviderConfig>) };
      } catch {
        // keep defaults
      }
    } else {
      const legacyClientId = localStorage.getItem('nc:gdrive:clientId');
      if (legacyClientId) {
        this.config.googleClientId = legacyClientId;
      }
    }

    const rawTokens = localStorage.getItem(TOKENS_KEY);
    if (rawTokens) {
      try {
        this.tokens = JSON.parse(rawTokens) as OAuthTokens;
      } catch {
        this.tokens = null;
      }
    }

    const rawState = localStorage.getItem(SYNC_STATE_KEY);
    if (rawState) {
      try {
        this.syncState = JSON.parse(rawState) as SyncState;
        this.folderId = this.syncState.folderId || null;
      } catch {
        this.syncState = null;
      }
    }
  }

  getConfig(): SyncProviderConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<SyncProviderConfig>): SyncProviderConfig {
    const providerChanged = patch.provider && patch.provider !== this.config.provider;
    this.config = { ...this.config, ...patch };
    localStorage.setItem(CONFIG_KEY, JSON.stringify(this.config));
    if (providerChanged) {
      this.session = null;
      this.folderId = null;
      this.syncState = null;
      localStorage.removeItem(SYNC_STATE_KEY);
    }
    return this.getConfig();
  }

  isReadyToUnlock(): boolean {
    if (this.config.provider === 'webdav') {
      return Boolean(this.config.webdavUrl.trim() && this.config.webdavUsername.trim() && this.config.webdavPassword);
    }
    if (this.config.provider === 'github') {
      return Boolean(this.config.githubRepo.trim() && this.config.githubToken.trim());
    }
    return Boolean(this.tokens?.accessToken);
  }

  isSignedInGoogle(): boolean {
    return Boolean(this.tokens?.accessToken);
  }

  isUnlocked(): boolean {
    return Boolean(this.session && this.folderId);
  }

  getLastSyncedAt(): string | null {
    return this.syncState?.lastSyncedAt ?? null;
  }

  signOut() {
    this.tokens = null;
    this.session = null;
    this.folderId = null;
    localStorage.removeItem(TOKENS_KEY);
  }

  lockVault() {
    this.session = null;
  }

  private createTransport(): DriveTransport {
    if (this.config.provider === 'webdav') {
      if (!this.config.webdavUrl.trim()) {
        throw new Error('Please enter your WebDAV server URL');
      }
      return new WebDavTransport({
        baseUrl: this.config.webdavUrl,
        username: this.config.webdavUsername,
        password: this.config.webdavPassword,
        fetcher: tauriNativeHttpFetcher,
      });
    }

    if (this.config.provider === 'github') {
      if (!this.config.githubRepo.trim() || !this.config.githubToken.trim()) {
        throw new Error('Please enter your GitHub repository (owner/repo) and Personal Access Token');
      }
      return new GitHubRepoTransport({
        repo: this.config.githubRepo,
        branch: this.config.githubBranch || 'main',
        token: this.config.githubToken,
        fetcher: tauriNativeHttpFetcher,
      });
    }

    return new GoogleDriveApiTransport(() => this.getValidAccessToken());
  }

  private createEngine(): EncryptedDriveSyncEngine {
    return new EncryptedDriveSyncEngine(this.createTransport());
  }

  private async getValidAccessToken(): Promise<string> {
    if (!this.tokens) {
      throw new Error('Not connected to Google Drive');
    }
    if (Date.now() < this.tokens.expiresAt) {
      return this.tokens.accessToken;
    }
    if (!this.tokens.refreshToken) {
      throw new Error('Google session expired: please sign in again');
    }
    if (!this.config.googleClientId.trim()) {
      throw new Error('Missing Google OAuth Client ID');
    }
    const refreshed = await refreshAccessToken({
      clientId: this.config.googleClientId.trim(),
      refreshToken: this.tokens.refreshToken,
    });
    this.tokens = refreshed;
    localStorage.setItem(TOKENS_KEY, JSON.stringify(refreshed));
    return refreshed.accessToken;
  }

  async signInWithGoogle(clientId: string): Promise<void> {
    this.updateConfig({ googleClientId: clientId.trim() });
    if (!this.config.googleClientId) {
      throw new Error('Please enter your Google OAuth Client ID first');
    }
    if (!isTauriRuntime()) {
      throw new Error(
        'Loopback OAuth sign-in is available in the Tauri desktop/mobile app (see docs/google-drive-setup.md).',
      );
    }

    const { invoke } = await import('@tauri-apps/api/core');
    const { openUrl } = await import('@tauri-apps/plugin-opener');

    const port = await invoke<number>('oauth_start_loopback');
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const pkce = await generatePkcePair();
    const expectedState = generateOAuthState();

    const authUrl = buildGoogleAuthUrl({
      clientId: this.config.googleClientId,
      redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: expectedState,
    });

    const callbackPromise = invoke<OAuthCallbackResult>('oauth_wait_for_callback', { port });
    await openUrl(authUrl);
    const result = await callbackPromise;

    if (result.error) {
      throw new Error(`Google OAuth error: ${result.error}`);
    }
    if (!result.code || result.state !== expectedState) {
      throw new Error('Invalid OAuth response or state mismatch');
    }

    const tokens = await exchangeCodeForTokens({
      clientId: this.config.googleClientId,
      code: result.code,
      codeVerifier: pkce.codeVerifier,
      redirectUri,
    });

    this.tokens = tokens;
    localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
  }

  async unlockOrCreateVault(password: string): Promise<{ created: boolean }> {
    const engine = this.createEngine();
    const res = await engine.initOrUnlockRemoteVault(password);
    this.session = res.session;
    this.folderId = res.folderId;
    if (!this.syncState || this.syncState.vaultId !== res.session.vaultId) {
      this.syncState = {
        vaultId: res.session.vaultId,
        folderId: res.folderId,
        fileMap: {},
      };
      localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(this.syncState));
    }
    return { created: res.created };
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    if (!this.folderId) throw new Error('Remote vault is not initialized');
    const engine = this.createEngine();
    const rotated = await engine.rotateRemotePassword(
      this.folderId,
      currentPassword,
      newPassword,
    );
    this.session = rotated.session;
  }

  async syncNow(storage: LocalVaultStorage): Promise<{ report: SyncReport; mergedTree: VaultTreeState }> {
    if (!this.session || !this.folderId) {
      throw new Error('Unlock the vault with your Master Password first');
    }

    const engine = this.createEngine();
    const localAdapter: SyncLocalAdapter = {
      loadTree: () => storage.loadTree(),
      saveTree: (tree) => storage.saveTree(tree),
      readNote: (tree, noteId) => storage.readNoteBody(tree, noteId),
      writeNote: (tree, doc) => storage.writeNote(tree, doc),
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
    };

    const currentState: SyncState = this.syncState ?? {
      vaultId: this.session.vaultId,
      folderId: this.folderId,
      fileMap: {},
    };

    const result = await engine.syncVault({
      session: this.session,
      local: localAdapter,
      state: currentState,
      deviceName: navigator.platform || 'NoteCatcher',
    });

    this.syncState = result.state;
    localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(result.state));
    return { report: result.report, mergedTree: result.mergedTree };
  }
}
