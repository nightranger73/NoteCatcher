import {
  buildAssetFilename,
  computeSha256Hex,
  detectImageMimeType,
  type VaultTreeState,
} from '@notecatcher/core';
import { decodeDataUri, rewriteMarkdownImageUrls } from '@notecatcher/clipper-core';
import { base64ToBytes, bytesToBase64 } from '@notecatcher/crypto';
import {
  DEFAULT_DROPBOX_APP_KEY,
  DropboxVaultTransport,
  EncryptedCloudSyncEngine,
  exchangeDropboxAuthCode,
  refreshDropboxAccessToken,
  startDropboxPkceAuth,
  type DropboxTokens,
} from '@notecatcher/sync';

const BUILTIN_DROPBOX_APP_KEY =
  (import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined)?.trim() || DEFAULT_DROPBOX_APP_KEY;

export interface ExtensionSettings {
  locale: 'en' | 'it' | 'fr' | 'de' | 'es' | 'pt' | 'zh' | 'ko';
  bridgePort: number;
  bridgeToken: string;
  deliveryMode: 'auto' | 'local' | 'cloud';
  dropboxAppKey: string;
  masterPassword: string;
}

const DEFAULT_SETTINGS: ExtensionSettings = {
  locale: 'en',
  bridgePort: 41923,
  bridgeToken: '',
  deliveryMode: 'auto',
  dropboxAppKey: '',
  masterPassword: '',
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function effectiveAppKey(settings: ExtensionSettings): string {
  return settings.dropboxAppKey.trim() || BUILTIN_DROPBOX_APP_KEY;
}

async function getSettings(): Promise<ExtensionSettings> {
  const res = await browser.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(res.settings as Partial<ExtensionSettings> | undefined) };
}

async function getStoredTokens(): Promise<DropboxTokens | null> {
  const res = await browser.storage.local.get('dropboxTokens');
  return (res.dropboxTokens as DropboxTokens | undefined) ?? null;
}

async function getValidAccessToken(settings: ExtensionSettings): Promise<string> {
  const tokens = await getStoredTokens();
  if (!tokens?.refreshToken) throw new Error('Not connected to Dropbox');
  if (Date.now() < tokens.expiresAt) return tokens.accessToken;

  const refreshed = await refreshDropboxAccessToken({
    appKey: effectiveAppKey(settings),
    refreshToken: tokens.refreshToken,
  });
  await browser.storage.local.set({ dropboxTokens: refreshed });
  return refreshed.accessToken;
}

async function isDropboxReady(settings: ExtensionSettings): Promise<boolean> {
  const tokens = await getStoredTokens();
  return Boolean(tokens?.refreshToken && settings.masterPassword);
}

function createDropboxEngine(settings: ExtensionSettings): EncryptedCloudSyncEngine {
  return new EncryptedCloudSyncEngine(
    new DropboxVaultTransport({
      getAccessToken: () => getValidAccessToken(settings),
    }),
  );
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
    if (
      u &&
      (u.startsWith('http://') ||
        u.startsWith('https://') ||
        u.startsWith('data:') ||
        u.startsWith('blob:'))
    ) {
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
      // Tab restricted or navigated away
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
      // Skip unreachable images gracefully
    }
  }

  return { urlMap, assets: Array.from(assetsByFilename.values()) };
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

  if (!tree && (await isDropboxReady(settings))) {
    try {
      const engine = createDropboxEngine(settings);
      const { vaultRoot, session } = await engine.initOrUnlockRemoteVault(settings.masterPassword);
      const fetched = await engine.fetchRemoteTree(session, vaultRoot);
      tree = fetched.tree;
    } catch {
      // Ignore if Dropbox vault is not initialized yet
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
    const message = rawMessage as { type?: string; payload?: unknown; code?: string };

    if (message.type === 'GET_FOLDERS') {
      return (async () => {
        try {
          const settings = await getSettings();
          const folders = await listFoldersFromSources(settings);
          const desktopAlive = await isDesktopBridgeAlive(settings.bridgePort);
          const tokens = await getStoredTokens();
          const pending = await browser.storage.local.get('dropboxPendingVerifier');
          return {
            ok: true,
            folders,
            desktopAlive,
            hasBuiltInAppKey: Boolean(BUILTIN_DROPBOX_APP_KEY),
            dropboxAuthorized: Boolean(tokens?.refreshToken),
            dropboxAwaitingCode: Boolean(pending.dropboxPendingVerifier),
            cloudReady: Boolean(tokens?.refreshToken && settings.masterPassword),
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to load folders',
          };
        }
      })();
    }

    if (message.type === 'DROPBOX_BEGIN_AUTH') {
      return (async () => {
        try {
          const settings = await getSettings();
          const appKey = effectiveAppKey(settings);
          if (!appKey) {
            throw new Error('Dropbox App Key is not configured');
          }
          const pkce = await startDropboxPkceAuth(appKey);
          await browser.storage.local.set({ dropboxPendingVerifier: pkce.codeVerifier });
          await browser.tabs.create({ url: pkce.authUrl });
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to start Dropbox authorization',
          };
        }
      })();
    }

    if (message.type === 'DROPBOX_COMPLETE_AUTH') {
      return (async () => {
        try {
          const settings = await getSettings();
          const stored = await browser.storage.local.get('dropboxPendingVerifier');
          const verifier = stored.dropboxPendingVerifier as string | undefined;
          if (!verifier) {
            throw new Error('Click "Connect to Dropbox" first to start authorization');
          }
          const tokens = await exchangeDropboxAuthCode({
            appKey: effectiveAppKey(settings),
            code: message.code ?? '',
            codeVerifier: verifier,
          });
          await browser.storage.local.set({ dropboxTokens: tokens });
          await browser.storage.local.remove('dropboxPendingVerifier');
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Dropbox authorization failed',
          };
        }
      })();
    }

    if (message.type === 'DROPBOX_DISCONNECT') {
      return (async () => {
        await browser.storage.local.remove(['dropboxTokens', 'dropboxPendingVerifier']);
        return { ok: true };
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
            if (!(await isDropboxReady(settings))) {
              throw new Error(
                'Desktop app is unreachable and Dropbox sync is not connected in settings.',
              );
            }
            const engine = createDropboxEngine(settings);
            const { vaultRoot, session } = await engine.initOrUnlockRemoteVault(
              settings.masterPassword,
            );
            await engine.uploadEncryptedClip({
              session,
              vaultRoot,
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
