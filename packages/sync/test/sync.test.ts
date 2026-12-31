import { describe, expect, it } from 'vitest';
import {
  buildAssetFilename,
  computeSha256Hex,
  createEmptyTree,
  createFolder,
  createNoteMeta,
  deleteNode,
  nowIso,
  type NoteDocument,
  type VaultTreeState,
} from '@notecatcher/core';
import { InvalidPasswordError, bytesToUtf8 } from '@notecatcher/crypto';
import {
  DropboxVaultTransport,
  EncryptedCloudSyncEngine,
  exchangeDropboxAuthCode,
  refreshDropboxAccessToken,
  startDropboxPkceAuth,
  type HttpFetcher,
  type SyncLocalAdapter,
  type SyncState,
} from '../src/index.ts';

class MemoryLocalAdapter implements SyncLocalAdapter {
  tree: VaultTreeState = createEmptyTree();
  notes = new Map<string, NoteDocument>();
  assets = new Map<string, Uint8Array>();

  async loadTree(): Promise<VaultTreeState> {
    return structuredClone(this.tree);
  }
  async saveTree(tree: VaultTreeState): Promise<void> {
    this.tree = structuredClone(tree);
  }
  async readNote(_tree: VaultTreeState, noteId: string): Promise<NoteDocument | null> {
    const doc = this.notes.get(noteId);
    return doc ? structuredClone(doc) : null;
  }
  async writeNote(_tree: VaultTreeState, doc: NoteDocument): Promise<void> {
    this.notes.set(doc.meta.id, structuredClone(doc));
  }
  async deleteNote(_tree: VaultTreeState, noteId: string): Promise<void> {
    this.notes.delete(noteId);
  }
  async readAsset(filename: string): Promise<Uint8Array | null> {
    const b = this.assets.get(filename);
    return b ? new Uint8Array(b) : null;
  }
  async writeAsset(filename: string, bytes: Uint8Array): Promise<void> {
    this.assets.set(filename, new Uint8Array(bytes));
  }
  async deleteAsset(filename: string): Promise<void> {
    this.assets.delete(filename);
  }
}

function createMockDropboxServer() {
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>(['']);

  const fetcher: HttpFetcher = async (req) => {
    const url = new URL(req.url);
    const makeResp = (status: number, body: Uint8Array | string = '') => {
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
      return {
        status,
        ok: status >= 200 && status < 300,
        headers: {},
        bytes,
        text: () => new TextDecoder().decode(bytes),
        json: <T,>() => JSON.parse(new TextDecoder().decode(bytes)) as T,
      };
    };

    if (url.pathname === '/oauth2/token') {
      const params = new URLSearchParams(String(req.body ?? ''));
      if (params.get('grant_type') === 'authorization_code') {
        return makeResp(
          200,
          JSON.stringify({
            access_token: 'sl.access-1',
            refresh_token: 'rt.forever-1',
            expires_in: 14400,
            account_id: 'dbid:123',
          }),
        );
      }
      if (params.get('grant_type') === 'refresh_token') {
        return makeResp(
          200,
          JSON.stringify({
            access_token: 'sl.access-refreshed',
            expires_in: 14400,
          }),
        );
      }
      return makeResp(400, JSON.stringify({ error: 'unsupported_grant_type' }));
    }

    if (url.pathname === '/2/files/create_folder_v2') {
      const { path } = JSON.parse(String(req.body)) as { path: string };
      if (folders.has(path)) return makeResp(409, JSON.stringify({ error_summary: 'path/conflict/folder' }));
      folders.add(path);
      return makeResp(200, JSON.stringify({ metadata: { path_lower: path } }));
    }

    if (url.pathname === '/2/files/list_folder') {
      const { path } = JSON.parse(String(req.body)) as { path: string };
      const prefix = path ? `${path}/` : '/';
      const entries = Array.from(files.keys())
        .filter((p) => p.startsWith(prefix))
        .map((p) => ({
          '.tag': 'file',
          name: p.slice(prefix.length),
          path_display: p,
          path_lower: p.toLowerCase(),
        }));
      return makeResp(200, JSON.stringify({ entries, cursor: 'c1', has_more: false }));
    }

    if (url.pathname === '/2/files/upload') {
      const arg = JSON.parse(req.headers?.['Dropbox-API-Arg'] ?? '{}') as { path: string };
      const bytes = req.body instanceof Uint8Array ? new Uint8Array(req.body) : new Uint8Array();
      files.set(arg.path, bytes);
      return makeResp(200, JSON.stringify({ path_display: arg.path }));
    }

    if (url.pathname === '/2/files/download') {
      const arg = JSON.parse(req.headers?.['Dropbox-API-Arg'] ?? '{}') as { path: string };
      const found = files.get(arg.path);
      return found ? makeResp(200, found) : makeResp(409, JSON.stringify({ error_summary: 'path/not_found' }));
    }

    if (url.pathname === '/2/files/delete_v2') {
      const { path } = JSON.parse(String(req.body)) as { path: string };
      if (!files.has(path)) return makeResp(409, JSON.stringify({ error_summary: 'path_lookup/not_found' }));
      files.delete(path);
      return makeResp(200, JSON.stringify({ metadata: { path_lower: path } }));
    }

    return makeResp(404);
  };

  return { files, fetcher };
}

const TEST_ITER = 10_000;

describe('@notecatcher/sync (Dropbox E2EE)', () => {
  it('completes Joplin-style Dropbox PKCE web authorization without redirect_uri and refreshes tokens', async () => {
    const server = createMockDropboxServer();
    const pkce = await startDropboxPkceAuth('test-app-key');
    expect(pkce.authUrl).toContain('https://www.dropbox.com/oauth2/authorize');
    expect(pkce.authUrl).toContain('token_access_type=offline');
    expect(pkce.authUrl).toContain('code_challenge_method=S256');
    expect(pkce.authUrl).not.toContain('redirect_uri');
    expect(pkce.authUrl).not.toContain('scope=');

    const tokens = await exchangeDropboxAuthCode({
      appKey: 'test-app-key',
      code: 'USER_PASTED_CODE',
      codeVerifier: pkce.codeVerifier,
      fetcher: server.fetcher,
    });
    expect(tokens.accessToken).toBe('sl.access-1');
    expect(tokens.refreshToken).toBe('rt.forever-1');

    const refreshed = await refreshDropboxAccessToken({
      appKey: 'test-app-key',
      refreshToken: tokens.refreshToken,
      fetcher: server.fetcher,
    });
    expect(refreshed.accessToken).toBe('sl.access-refreshed');
    expect(refreshed.refreshToken).toBe('rt.forever-1');
  });

  it('syncs E2EE notes, images, offline conflicts, and password rotation via Dropbox', async () => {
    const server = createMockDropboxServer();
    const transport = new DropboxVaultTransport({
      getAccessToken: async () => 'sl.access-1',
      fetcher: server.fetcher,
    });
    const engine = new EncryptedCloudSyncEngine(transport);

    const { vaultRoot, session: sessionA, created } = await engine.initOrUnlockRemoteVault(
      'master-secret-99',
      { iterations: TEST_ITER },
    );
    expect(created).toBe(true);

    const devA = new MemoryLocalAdapter();
    const imgBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4, 5]);
    const imgHash = await computeSha256Hex(imgBytes);
    const imgFile = buildAssetFilename(imgHash, 'image/png');
    await devA.writeAsset(imgFile, imgBytes);

    const fRes = createFolder(devA.tree, { name: 'Private Folder', id: 'f-priv' });
    const body = `# Secret Note\n\nImage: ![diagram](assets/${imgFile})`;
    const nRes = createNoteMeta(fRes.tree, {
      id: 'n-secret',
      title: 'Secret Note',
      parentId: 'f-priv',
      contentHash: await computeSha256Hex(body),
    });
    devA.tree = nRes.tree;
    await devA.writeNote(devA.tree, { meta: nRes.note, body });

    let stateA: SyncState = { vaultId: sessionA.vaultId, vaultRoot, fileMap: {} };
    const syncA1 = await engine.syncVault({
      session: sessionA,
      local: devA,
      state: stateA,
      deviceName: 'Home-PC',
    });
    stateA = syncA1.state;
    expect(syncA1.report.uploadedNotes).toBe(1);
    expect(syncA1.report.uploadedAssets).toBe(1);

    // Zero plaintext stored on Dropbox
    for (const bytes of server.files.values()) {
      expect(bytesToUtf8(bytes)).not.toContain('Secret Note');
      expect(bytesToUtf8(bytes)).not.toContain('Private Folder');
    }

    // Wrong password rejected on smartphone
    await expect(
      engine.initOrUnlockRemoteVault('wrong-pass', { iterations: TEST_ITER }),
    ).rejects.toBeInstanceOf(InvalidPasswordError);

    // Correct password unlocks and syncs on smartphone
    const { session: sessionB, created: createdB } = await engine.initOrUnlockRemoteVault(
      'master-secret-99',
      { iterations: TEST_ITER },
    );
    expect(createdB).toBe(false);

    const devB = new MemoryLocalAdapter();
    let stateB: SyncState = { vaultId: sessionB.vaultId, vaultRoot, fileMap: {} };
    const syncB1 = await engine.syncVault({
      session: sessionB,
      local: devB,
      state: stateB,
      deviceName: 'Work-Phone',
    });
    stateB = syncB1.state;
    expect(syncB1.report.downloadedNotes).toBe(1);
    expect(syncB1.report.downloadedAssets).toBe(1);
    expect(devB.notes.get('n-secret')?.body).toBe(body);
    expect(devB.assets.get(imgFile)).toEqual(imgBytes);

    // Offline conflict handling
    const bodyA2 = '# Edited at home';
    const nodeA = devA.tree.nodes['n-secret']!;
    if (nodeA.type === 'note') {
      nodeA.contentHash = await computeSha256Hex(bodyA2);
      nodeA.updatedAt = nowIso();
      await devA.writeNote(devA.tree, { meta: nodeA, body: bodyA2 });
    }
    await engine.syncVault({ session: sessionA, local: devA, state: stateA, deviceName: 'Home-PC' });

    const bodyB2 = '# Edited at work';
    const nodeB = devB.tree.nodes['n-secret']!;
    if (nodeB.type === 'note') {
      nodeB.contentHash = await computeSha256Hex(bodyB2);
      nodeB.updatedAt = nowIso();
      await devB.writeNote(devB.tree, { meta: nodeB, body: bodyB2 });
    }
    const syncB2 = await engine.syncVault({
      session: sessionB,
      local: devB,
      state: stateB,
      deviceName: 'Work-Phone',
    });
    expect(syncB2.report.conflicts).toHaveLength(1);
    expect(devB.notes.get('n-secret')?.body).toBe(bodyA2);
    expect(Array.from(devB.notes.values()).map((n) => n.body)).toContain(bodyB2);

    // Master password rotation
    await engine.rotateRemotePassword(vaultRoot, 'master-secret-99', 'new-pass-2026', {
      iterations: TEST_ITER,
    });
    const { session: rotated } = await engine.initOrUnlockRemoteVault('new-pass-2026', {
      iterations: TEST_ITER,
    });
    const fetched = await engine.fetchRemoteTree(rotated, vaultRoot);
    expect(fetched.tree?.nodes['f-priv']).toBeDefined();
  });

  it('uploads an encrypted browser clip directly to Dropbox', async () => {
    const server = createMockDropboxServer();
    const engine = new EncryptedCloudSyncEngine(
      new DropboxVaultTransport({ getAccessToken: async () => 'sl.access-1', fetcher: server.fetcher }),
    );
    const { vaultRoot, session } = await engine.initOrUnlockRemoteVault('clip-pass', {
      iterations: TEST_ITER,
    });

    const imgBytes = new Uint8Array([9, 8, 7, 6]);
    const imgHash = await computeSha256Hex(imgBytes);
    const imgFile = buildAssetFilename(imgHash, 'image/jpeg');

    const { noteId } = await engine.uploadEncryptedClip({
      session,
      vaultRoot,
      title: 'Clipped Article',
      markdown: `Clipped body ![photo](assets/${imgFile})`,
      sourceUrl: 'https://example.org/post',
      assets: [{ filename: imgFile, mimeType: 'image/jpeg', bytes: imgBytes, hash: imgHash }],
    });

    const dev = new MemoryLocalAdapter();
    const res = await engine.syncVault({
      session,
      local: dev,
      state: { vaultId: session.vaultId, vaultRoot, fileMap: {} },
    });
    expect(res.report.downloadedNotes).toBe(1);
    expect(res.report.downloadedAssets).toBe(1);
    expect(dev.notes.get(noteId)?.meta.sourceUrl).toBe('https://example.org/post');
  });

  it('removes deleted notes and orphaned assets from both Dropbox and other synced devices', async () => {
    const server = createMockDropboxServer();
    const transport = new DropboxVaultTransport({
      getAccessToken: async () => 'sl.access-1',
      fetcher: server.fetcher,
    });
    const engine = new EncryptedCloudSyncEngine(transport);
    const { vaultRoot, session } = await engine.initOrUnlockRemoteVault('del-pass', {
      iterations: TEST_ITER,
    });

    const devA = new MemoryLocalAdapter();
    const devB = new MemoryLocalAdapter();

    const imgBytes = new Uint8Array([1, 2, 3, 4]);
    const imgHash = await computeSha256Hex(imgBytes);
    const imgFile = buildAssetFilename(imgHash, 'image/png');
    devA.assets.set(imgFile, imgBytes);
    devA.tree.assets[imgFile] = {
      id: imgFile,
      hash: imgHash,
      filename: imgFile,
      mimeType: 'image/png',
      size: imgBytes.byteLength,
      createdAt: nowIso(),
    };

    const body = `Temp note ![pic](assets/${imgFile})`;
    const bodyHash = await computeSha256Hex(body);
    const noteRes = createNoteMeta(devA.tree, {
      title: 'To Delete',
      id: 'n-del',
      contentHash: bodyHash,
    });
    devA.tree = noteRes.tree;
    devA.notes.set('n-del', { meta: noteRes.note, body });

    // 1. Sync A -> Dropbox -> B
    const sA1 = await engine.syncVault({
      session,
      local: devA,
      state: { vaultId: session.vaultId, vaultRoot, fileMap: {} },
    });
    const sB1 = await engine.syncVault({
      session,
      local: devB,
      state: { vaultId: session.vaultId, vaultRoot, fileMap: {} },
    });
    expect(devB.notes.has('n-del')).toBe(true);
    expect(devB.assets.has(imgFile)).toBe(true);
    expect(server.files.has('/note-n-del.enc')).toBe(true);
    expect(server.files.has(`/asset-${imgFile}.enc`)).toBe(true);

    // 2. Delete note on Device A, then sync A and B
    const del = deleteNode(devA.tree, 'n-del', { soft: true });
    devA.tree = del.tree;
    devA.notes.delete('n-del');
    devA.assets.delete(imgFile);

    await engine.syncVault({ session, local: devA, state: sA1.state });
    expect(server.files.has('/note-n-del.enc')).toBe(false);
    expect(server.files.has(`/asset-${imgFile}.enc`)).toBe(false);

    await engine.syncVault({ session, local: devB, state: sB1.state });
    expect(devB.notes.has('n-del')).toBe(false);
    expect(devB.assets.has(imgFile)).toBe(false);
  });
});
