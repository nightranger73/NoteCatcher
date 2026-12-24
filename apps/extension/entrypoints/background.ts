import {
  buildAssetFilename,
  computeSha256Hex,
  detectImageMimeType,
  type VaultTreeState,
} from '@notecatcher/core';
import { decodeDataUri, rewriteMarkdownImageUrls } from '@notecatcher/clipper-core';
import { base64ToBytes, bytesToBase64 } from '@notecatcher/crypto';
import {
  EncryptedDriveSyncEngine,
  GitHubRepoTransport,
  GoogleDriveApiTransport,
  WebDavTransport,
  buildGoogleAuthUrl,
  exchangeCodeForTokens,
  generateOAuthState,
  generatePkcePair,
  refreshAccessToken,
  type DriveTransport,
  type OAuthTokens,
} from '@notecatcher/sync-gdrive';

export interface ExtensionSettings {
  locale: 'en' | 'it' | 'fr' | 'de' | 'es' | 'pt' | 'zh' | 'ko';
  bridgePort: number;
  bridgeToken: string;
  deliveryMode: 'auto' | 'local' | 'cloud';
  cloudProvider: 'webdav' | 'github' | 'gdrive';
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  githubRepo: string;
  githubBranch: string;
  githubToken: string;
  googleClientId: string;
  masterPassword: string;
}

const DEFAULT_SETTINGS: ExtensionSettings = {
  locale: 'en',
  bridgePort: 41923,
  bridgeToken: '',
  deliveryMode: 'auto',
  cloudProvider: 'webdav',
  webdavUrl: '',
  webdavUsername: '',
  webdavPassword: '',
  githubRepo: '',
  githubBranch: 'main',
  githubToken: '',
  googleClientId: '',
  masterPassword: '',
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

async function getSettings(): Promise<ExtensionSettings> {
  const res = await browser.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(res.settings as Partial<ExtensionSettings> | undefined) };
}

async function getStoredTokens(): Promise<OAuthTokens | null> {
  const res = await browser.storage.local.get('gdriveTokens');
  return (res.gdriveTokens as OAuthTokens | undefined) ?? null;
}

async function getValidAccessToken(settings: ExtensionSettings): Promise<string> {
  const tokens = await getStoredTokens();
  if (!tokens) throw new Error('Not connected to Google Drive');
  if (Date.now() < tokens.expiresAt) return tokens.accessToken;
  if (!tokens.refreshToken) throw new Error('Google session expired: please sign in again in settings');
  const refreshed = await refreshAccessToken({
    clientId: settings.googleClientId,
    refreshToken: tokens.refreshToken,
  });
  await browser.storage.local.set({ gdriveTokens: refreshed });
  return refreshed.accessToken;
}

async function isDesktopBridgeAlive(port: number): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

function extractMarkdownImageUrls(markdown: string): string[] {
  const urls = new Set<string>();
  const regex = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of markdown.matchAll(regex)) {
    const u = match[1]?.trim();
    if (u && (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('data:') || u.startsWith('blob:'))) {
      urls.add(u);
    }
  }
  return Array.from(urls);
}

async function downloadSingleImage(
  url: string,
  tabId?: number,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (url.startsWith('data:')) {
    const decoded = decodeDataUri(url);
    if (!decoded) return null;
    const sniffed = detectImageMimeType(decoded.bytes, decoded.mimeType);
    if (!sniffed) return null;
    return { bytes: decoded.bytes, mimeType: sniffed };
  }

  // 1. Try background fetch without credentials first (avoids Chrome CORS failure on wildcard CDNs)
  if (url.startsWith('http://') || url.startsWith('https://')) {
    for (const creds of ['omit', 'include'] as const) {
      try {
        const res = await fetch(url, { credentials: creds, redirect: 'follow' });
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) continue;
        const bytes = new Uint8Array(buf);
        const mimeType = detectImageMimeType(bytes, res.headers.get('content-type'), url);
        if (mimeType) {
          return { bytes, mimeType };
        }
      } catch {
        // Try next strategy
      }
    }
  }

  // 2. Fallback: ask the active page's content script to fetch with exact Referer / session / blob access
  if (typeof tabId === 'number') {
    try {
      const tabRes = (await browser.tabs.sendMessage(tabId, {
        type: 'FETCH_IMAGE_IN_TAB',
        url,
      })) as { ok?: boolean; base64?: string; mimeType?: string } | undefined;
      if (tabRes?.ok && tabRes.base64) {
        const bytes = base64ToBytes(tabRes.base64);
        const mimeType = detectImageMimeType(bytes, tabRes.mimeType, url);
        if (mimeType) {
          return { bytes, mimeType };
        }
      }
    } catch {
      // Tab may have navigated away or restricted
    }
  }

  return null;
}

async function fetchImageAssets(
  imageUrls: string[],
  markdown: string,
  tabId?: number,
): Promise<{
  urlMap: Record<string, string>;
  assets: { filename: string; mimeType: string; bytes: Uint8Array; hash: string }[];
}> {
  const allUrls = Array.from(new Set([...imageUrls, ...extractMarkdownImageUrls(markdown)]));
  const urlMap: Record<string, string> = {};
  const assetsByFilename = new Map<
    string,
    { filename: string; mimeType: string; bytes: Uint8Array; hash: string }
  >();

  for (const url of allUrls) {
    try {
      const downloaded = await downloadSingleImage(url, tabId);
      if (!downloaded) continue;
      const hash = await computeSha256Hex(downloaded.bytes);
      const filename = buildAssetFilename(hash, downloaded.mimeType);
      urlMap[url] = filename;
      if (!assetsByFilename.has(filename)) {
        assetsByFilename.set(filename, {
          filename,
          mimeType: downloaded.mimeType,
          bytes: downloaded.bytes,
          hash,
        });
      }
    } catch {
      // Skip unreachable images gracefully without failing the clip
    }
  }

  return { urlMap, assets: Array.from(assetsByFilename.values()) };
}

async function isCloudConfigured(settings: ExtensionSettings): Promise<boolean> {
  if (!settings.masterPassword) return false;
  if (settings.cloudProvider === 'webdav') {
    return Boolean(settings.webdavUrl.trim() && settings.webdavUsername.trim() && settings.webdavPassword);
  }
  if (settings.cloudProvider === 'github') {
    return Boolean(settings.githubRepo.trim() && settings.githubToken.trim());
  }
  const tokens = await getStoredTokens();
  return Boolean(settings.googleClientId.trim() && tokens?.accessToken);
}

function createCloudTransport(settings: ExtensionSettings): DriveTransport {
  if (settings.cloudProvider === 'webdav') {
    return new WebDavTransport({
      baseUrl: settings.webdavUrl,
      username: settings.webdavUsername,
      password: settings.webdavPassword,
    });
  }
  if (settings.cloudProvider === 'github') {
    return new GitHubRepoTransport({
      repo: settings.githubRepo,
      branch: settings.githubBranch || 'main',
      token: settings.githubToken,
    });
  }
  return new GoogleDriveApiTransport(() => getValidAccessToken(settings));
}

async function listFoldersFromSources(
  settings: ExtensionSettings,
): Promise<{ id: string; label: string }[]> {
  let tree: VaultTreeState | null = null;

  if (settings.bridgeToken && (await isDesktopBridgeAlive(settings.bridgePort))) {
    const res = await fetch(`http://127.0.0.1:${settings.bridgePort}/tree`, {
      headers: { Authorization: `Bearer ${settings.bridgeToken}` },
    });
    if (res.ok) {
      tree = (await res.json()) as VaultTreeState;
    }
  }

  if (!tree && (await isCloudConfigured(settings))) {
    try {
      const transport = createCloudTransport(settings);
      const engine = new EncryptedDriveSyncEngine(transport);
      const { folderId, session } = await engine.initOrUnlockRemoteVault(settings.masterPassword);
      const fetched = await engine.fetchRemoteTree(session, folderId);
      tree = fetched.tree;
    } catch {
      // Ignore if remote sync not ready
    }
  }

  if (!tree) return [];

  const folders = Object.values(tree.nodes).filter((n) => n.type === 'folder' && !n.deletedAt);
  const byId = new Map(folders.map((f) => [f.id, f]));

  return folders
    .map((f) => {
      const parts: string[] = [f.type === 'folder' ? f.name : ''];
      let cur = f.parentId;
      while (cur) {
        const parent = byId.get(cur);
        if (!parent || parent.type !== 'folder') break;
        parts.unshift(parent.name);
        cur = parent.parentId;
      }
      return { id: f.id, label: parts.join(' / ') };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((rawMessage: unknown) => {
    if (!rawMessage || typeof rawMessage !== 'object') return;
    const message = rawMessage as { type?: string; payload?: unknown };

    if (message.type === 'GET_FOLDERS') {
      return (async () => {
        try {
          const settings = await getSettings();
          const folders = await listFoldersFromSources(settings);
          const desktopAlive = await isDesktopBridgeAlive(settings.bridgePort);
          const cloudReady = await isCloudConfigured(settings);
          const tokens = await getStoredTokens();
          return {
            ok: true,
            folders,
            desktopAlive,
            gdriveConnected: Boolean(tokens?.accessToken),
            cloudReady,
            redirectUri: browser.identity.getRedirectURL(),
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to load folders',
          };
        }
      })();
    }

    if (message.type === 'GDRIVE_SIGN_IN') {
      return (async () => {
        try {
          const settings = await getSettings();
          if (!settings.googleClientId) {
            throw new Error('Please enter your Google OAuth Client ID before signing in');
          }
          const redirectUri = browser.identity.getRedirectURL();
          const pkce = await generatePkcePair();
          const expectedState = generateOAuthState();
          const authUrl = buildGoogleAuthUrl({
            clientId: settings.googleClientId,
            redirectUri,
            codeChallenge: pkce.codeChallenge,
            state: expectedState,
          });

          const callbackUrlStr = await browser.identity.launchWebAuthFlow({
            url: authUrl,
            interactive: true,
          });
          if (!callbackUrlStr) throw new Error('Authentication cancelled');

          const callbackUrl = new URL(callbackUrlStr);
          const code = callbackUrl.searchParams.get('code');
          const state = callbackUrl.searchParams.get('state');
          if (!code || state !== expectedState) {
            throw new Error('Invalid Google OAuth response');
          }

          const tokens = await exchangeCodeForTokens({
            clientId: settings.googleClientId,
            code,
            codeVerifier: pkce.codeVerifier,
            redirectUri,
          });
          await browser.storage.local.set({ gdriveTokens: tokens });
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Google authentication failed',
          };
        }
      })();
    }

    if (message.type === 'SAVE_CLIP') {
      return (async () => {
        try {
          const settings = await getSettings();
          const payload = message.payload as {
            title: string;
            markdown: string;
            imageUrls: string[];
            sourceUrl: string;
            parentId: string | null;
            tags: string[];
            tabId?: number;
          };

          const { urlMap, assets } = await fetchImageAssets(
            payload.imageUrls ?? [],
            payload.markdown,
            payload.tabId,
          );
          const finalMarkdown = rewriteMarkdownImageUrls(payload.markdown, urlMap);

          const tryLocal = settings.deliveryMode === 'local' || settings.deliveryMode === 'auto';
          const tryCloud = settings.deliveryMode === 'cloud' || settings.deliveryMode === 'auto';

          if (tryLocal && settings.bridgeToken && (await isDesktopBridgeAlive(settings.bridgePort))) {
            const res = await fetch(`http://127.0.0.1:${settings.bridgePort}/clip`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${settings.bridgeToken}`,
              },
              body: JSON.stringify({
                title: payload.title,
                markdown: finalMarkdown,
                parentId: payload.parentId,
                sourceUrl: payload.sourceUrl,
                tags: payload.tags,
                assets: assets.map((a) => ({
                  filename: a.filename,
                  mimeType: a.mimeType,
                  base64: bytesToBase64(a.bytes),
                })),
              }),
            });
            if (!res.ok) {
              throw new Error(`Desktop bridge error (${res.status}): check your pairing token`);
            }
            return {
              ok: true,
              target: 'desktop',
              imageCount: assets.length,
            };
          }

          if (tryCloud) {
            if (!(await isCloudConfigured(settings))) {
              throw new Error(
                'Desktop app is unreachable and encrypted cloud sync is not configured in settings.',
              );
            }
            const transport = createCloudTransport(settings);
            const engine = new EncryptedDriveSyncEngine(transport);
            const { folderId, session } = await engine.initOrUnlockRemoteVault(
              settings.masterPassword,
            );
            await engine.uploadEncryptedClip({
              session,
              folderId,
              title: payload.title,
              markdown: finalMarkdown,
              parentId: payload.parentId,
              sourceUrl: payload.sourceUrl,
              tags: payload.tags,
              assets,
            });
            return {
              ok: true,
              target: 'cloud',
              imageCount: assets.length,
            };
          }

          throw new Error('NoteCatcher desktop app is not running (local bridge unreachable).');
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to save web clip',
          };
        }
      })();
    }
  });
});
