import type { VaultTreeState } from '@notecatcher/core';
import type { VaultSession } from '@notecatcher/crypto';
import {
  EncryptedDriveSyncEngine,
  GoogleDriveApiTransport,
  buildGoogleAuthUrl,
  exchangeCodeForTokens,
  generateOAuthState,
  generatePkcePair,
  refreshAccessToken,
  type OAuthTokens,
  type SyncLocalAdapter,
  type SyncReport,
  type SyncState,
} from '@notecatcher/sync-gdrive';
import { isTauriRuntime, type LocalVaultStorage } from './vaultStorage.ts';

const TOKENS_KEY = 'nc:gdrive:tokens:v1';
const SYNC_STATE_KEY = 'nc:gdrive:syncState:v1';

interface OAuthCallbackResult {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  redirectUri: string;
}

export class DriveSyncController {
  private tokens: OAuthTokens | null = null;
  private session: VaultSession | null = null;
  private folderId: string | null = null;
  private syncState: SyncState | null = null;
  private clientId = '';

  constructor() {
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

  setClientId(clientId: string) {
    this.clientId = clientId.trim();
  }

  isSignedIn(): boolean {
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
    localStorage.removeItem(TOKENS_KEY);
  }

  private createEngine(): EncryptedDriveSyncEngine {
    const transport = new GoogleDriveApiTransport(() => this.getValidAccessToken());
    return new EncryptedDriveSyncEngine(transport);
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
    if (!this.clientId) {
      throw new Error('Missing Google OAuth Client ID');
    }
    const refreshed = await refreshAccessToken({
      clientId: this.clientId,
      refreshToken: this.tokens.refreshToken,
    });
    this.tokens = refreshed;
    localStorage.setItem(TOKENS_KEY, JSON.stringify(refreshed));
    return refreshed.accessToken;
  }

  async signInWithGoogle(clientId: string): Promise<void> {
    this.clientId = clientId.trim();
    if (!this.clientId) {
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
      clientId: this.clientId,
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
      clientId: this.clientId,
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
