import { describe, expect, it } from 'vitest';
import {
  buildAssetFilename,
  computeSha256Hex,
  createEmptyTree,
  createFolder,
  createNoteMeta,
  nowIso,
  type NoteDocument,
  type VaultTreeState,
} from '@notecatcher/core';
import { InvalidPasswordError, bytesToUtf8 } from '@notecatcher/crypto';
import {
  EncryptedDriveSyncEngine,
  GitHubRepoTransport,
  WebDavTransport,
  buildGoogleAuthUrl,
  generatePkcePair,
  type DriveChangeEntry,
  type DriveFileEntry,
  type DriveTransport,
  type HttpFetcher,
  type SyncLocalAdapter,
  type SyncState,
} from '../src/index.ts';

class MemoryDriveTransport implements DriveTransport {
  folders = new Map<string, string>();
  files = new Map<string, { meta: DriveFileEntry; folderId: string; bytes: Uint8Array }>();
  private seq = 1;

  async findOrCreateVaultFolder(folderName: string): Promise<string> {
    const existing = this.folders.get(folderName);
    if (existing) return existing;
    const id = `folder-${this.seq++}`;
    this.folders.set(folderName, id);
    return id;
  }

  async listFiles(folderId: string): Promise<DriveFileEntry[]> {
    return Array.from(this.files.values())
      .filter((f) => f.folderId === folderId)
      .map((f) => f.meta);
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    const entry = this.files.get(fileId);
    if (!entry) throw new Error(`File not found: ${fileId}`);
    return new Uint8Array(entry.bytes);
  }

  async uploadBytes(params: {
    folderId: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<DriveFileEntry> {
    const id = params.existingFileId ?? `file-${this.seq++}`;
    const meta: DriveFileEntry = {
      id,
      name: params.name,
      mimeType: params.mimeType ?? 'application/octet-stream',
      modifiedTime: nowIso(),
    };
    this.files.set(id, { meta, folderId: params.folderId, bytes: new Uint8Array(params.bytes) });
    return meta;
  }

  async deleteFile(fileId: string): Promise<void> {
    this.files.delete(fileId);
  }

  async getStartPageToken(): Promise<string> {
    return String(this.seq);
  }

  async listChanges(pageToken: string): Promise<{
    changes: DriveChangeEntry[];
    newStartPageToken: string;
  }> {
    return { changes: [], newStartPageToken: pageToken };
  }
}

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
  async readAsset(filename: string): Promise<Uint8Array | null> {
    const b = this.assets.get(filename);
    return b ? new Uint8Array(b) : null;
  }
  async writeAsset(filename: string, bytes: Uint8Array): Promise<void> {
    this.assets.set(filename, new Uint8Array(bytes));
  }
}

const TEST_ITER = 10_000;

describe('@notecatcher/sync-gdrive', () => {
  it('generates PKCE OAuth URL with drive.file scope', async () => {
    const pkce = await generatePkcePair();
    const url = buildGoogleAuthUrl({
      clientId: 'client-123',
      redirectUri: 'http://127.0.0.1:41900/callback',
      codeChallenge: pkce.codeChallenge,
      state: 'st-1',
    });
    expect(url).toContain('scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file');
    expect(url).toContain('code_challenge_method=S256');
  });

  it('syncs encrypted notes and images across two devices with zero plaintext on Drive', async () => {
    const drive = new MemoryDriveTransport();
    const engine = new EncryptedDriveSyncEngine(drive);

    // Device A initializes vault and adds a note + image
    const devA = new MemoryLocalAdapter();
    const { folderId, session: sessionA, created } = await engine.initOrUnlockRemoteVault(
      'master-secret-99',
      { iterations: TEST_ITER },
    );
    expect(created).toBe(true);

    const imgBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4, 5]);
    const imgHash = await computeSha256Hex(imgBytes);
    const imgFile = buildAssetFilename(imgHash, 'image/png');
    await devA.writeAsset(imgFile, imgBytes);

    const fRes = createFolder(devA.tree, { name: 'Privato', id: 'f-priv' });
    const body = `# Piano Segreto\n\nImmagine: ![schema](assets/${imgFile})`;
    const nRes = createNoteMeta(fRes.tree, {
      id: 'n-secret',
      title: 'Piano Segreto',
      parentId: 'f-priv',
      contentHash: await computeSha256Hex(body),
    });
    devA.tree = nRes.tree;
    await devA.writeNote(devA.tree, { meta: nRes.note, body });

    let stateA: SyncState = { vaultId: sessionA.vaultId, folderId, fileMap: {} };
    const syncA1 = await engine.syncVault({
      session: sessionA,
      local: devA,
      state: stateA,
      deviceName: 'Linux-Laptop',
    });
    stateA = syncA1.state;
    expect(syncA1.report.uploadedNotes).toBe(1);
    expect(syncA1.report.uploadedAssets).toBe(1);

    // Verify ZERO plaintext leakage on Google Drive
    for (const file of drive.files.values()) {
      const asText = bytesToUtf8(file.bytes);
      expect(asText).not.toContain('Piano Segreto');
      expect(asText).not.toContain('Privato');
    }

    // Wrong password rejected on Device B
    await expect(
      engine.initOrUnlockRemoteVault('wrong-pass', { iterations: TEST_ITER }),
    ).rejects.toBeInstanceOf(InvalidPasswordError);

    // Device B unlocks with correct password and pulls everything
    const devB = new MemoryLocalAdapter();
    const { session: sessionB, created: createdB } = await engine.initOrUnlockRemoteVault(
      'master-secret-99',
      { iterations: TEST_ITER },
    );
    expect(createdB).toBe(false);

    let stateB: SyncState = { vaultId: sessionB.vaultId, folderId, fileMap: {} };
    const syncB1 = await engine.syncVault({
      session: sessionB,
      local: devB,
      state: stateB,
      deviceName: 'Android-Phone',
    });
    stateB = syncB1.state;
    expect(syncB1.report.downloadedNotes).toBe(1);
    expect(syncB1.report.downloadedAssets).toBe(1);
    expect(devB.notes.get('n-secret')?.body).toBe(body);
    expect(devB.assets.get(imgFile)).toEqual(imgBytes);

    // Simulate offline conflict: both Device A and Device B modify n-secret
    const bodyA2 = '# Versione A modificata offline';
    const hashA2 = await computeSha256Hex(bodyA2);
    const nodeA = devA.tree.nodes['n-secret']!;
    if (nodeA.type === 'note') {
      nodeA.contentHash = hashA2;
      nodeA.updatedAt = nowIso();
      await devA.writeNote(devA.tree, { meta: nodeA, body: bodyA2 });
    }
    const syncA2 = await engine.syncVault({
      session: sessionA,
      local: devA,
      state: stateA,
      deviceName: 'Linux-Laptop',
    });
    stateA = syncA2.state;

    const bodyB2 = '# Versione B modificata offline';
    const hashB2 = await computeSha256Hex(bodyB2);
    const nodeB = devB.tree.nodes['n-secret']!;
    if (nodeB.type === 'note') {
      nodeB.contentHash = hashB2;
      nodeB.updatedAt = nowIso();
      await devB.writeNote(devB.tree, { meta: nodeB, body: bodyB2 });
    }
    const syncB2 = await engine.syncVault({
      session: sessionB,
      local: devB,
      state: stateB,
      deviceName: 'Android-Phone',
    });

    // Neither edit is lost: remote wins on original ID, local edit saved as conflict copy!
    expect(syncB2.report.conflicts).toHaveLength(1);
    expect(devB.notes.get('n-secret')?.body).toBe(bodyA2);
    const allBodies = Array.from(devB.notes.values()).map((n) => n.body);
    expect(allBodies).toContain(bodyB2);

    // Password rotation works and Device A can still decrypt using new password
    await engine.rotateRemotePassword(folderId, 'master-secret-99', 'new-pass-2026', {
      iterations: TEST_ITER,
    });
    const { session: rotatedSession } = await engine.initOrUnlockRemoteVault('new-pass-2026', {
      iterations: TEST_ITER,
    });
    const fetched = await engine.fetchRemoteTree(rotatedSession, folderId);
    expect(fetched.tree?.nodes['f-priv']).toBeDefined();
  });

  it('uploads an encrypted web clip directly to Google Drive', async () => {
    const drive = new MemoryDriveTransport();
    const engine = new EncryptedDriveSyncEngine(drive);
    const { folderId, session } = await engine.initOrUnlockRemoteVault('clip-pass', {
      iterations: TEST_ITER,
    });

    const imgBytes = new Uint8Array([9, 8, 7, 6]);
    const imgHash = await computeSha256Hex(imgBytes);
    const imgFile = buildAssetFilename(imgHash, 'image/jpeg');

    const { noteId } = await engine.uploadEncryptedClip({
      session,
      folderId,
      title: 'Articolo Catturato',
      markdown: `Testo ritagliato ![foto](assets/${imgFile})`,
      sourceUrl: 'https://example.org/post',
      assets: [{ filename: imgFile, mimeType: 'image/jpeg', bytes: imgBytes, hash: imgHash }],
    });

    const dev = new MemoryLocalAdapter();
    const res = await engine.syncVault({
      session,
      local: dev,
      state: { vaultId: session.vaultId, folderId, fileMap: {} },
    });
    expect(res.report.downloadedNotes).toBe(1);
    expect(res.report.downloadedAssets).toBe(1);
    expect(dev.notes.get(noteId)?.meta.sourceUrl).toBe('https://example.org/post');
  });

  it('syncs encrypted vault over WebDAV (zero-MFA) without exposing plaintext', async () => {
    const store = new Map<string, Uint8Array>();
    const mockWebDavFetcher: HttpFetcher = async (req) => {
      const path = new URL(req.url).pathname;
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

      if (req.method === 'MKCOL') return makeResp(201);
      if (req.method === 'PUT') {
        const b = typeof req.body === 'string' ? new TextEncoder().encode(req.body) : req.body ?? new Uint8Array();
        store.set(path, new Uint8Array(b));
        return makeResp(201);
      }
      if (req.method === 'GET') {
        const existing = store.get(path);
        return existing ? makeResp(200, existing) : makeResp(404);
      }
      if (req.method === 'PROPFIND') {
        const itemsXml = Array.from(store.keys())
          .filter((p) => p.startsWith(path.replace(/\/$/, '') + '/'))
          .map((p) => `<d:response><d:href>${p}</d:href><d:propstat><d:prop></d:prop></d:propstat></d:response>`)
          .join('');
        return makeResp(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${itemsXml}</d:multistatus>`);
      }
      return makeResp(404);
    };

    const transport = new WebDavTransport({
      baseUrl: 'https://cloud.example.org/remote.php/dav/files/alice',
      username: 'alice',
      password: 'app-password',
      fetcher: mockWebDavFetcher,
    });
    const engine = new EncryptedDriveSyncEngine(transport);

    const { folderId, session } = await engine.initOrUnlockRemoteVault('dav-master-pass', {
      iterations: TEST_ITER,
    });
    const devA = new MemoryLocalAdapter();
    const noteBody = '# Private WebDAV Note\nTop secret text';
    const nRes = createNoteMeta(devA.tree, {
      id: 'n-dav-1',
      title: 'Private WebDAV Note',
      contentHash: await computeSha256Hex(noteBody),
    });
    devA.tree = nRes.tree;
    await devA.writeNote(devA.tree, { meta: nRes.note, body: noteBody });

    await engine.syncVault({
      session,
      local: devA,
      state: { vaultId: session.vaultId, folderId, fileMap: {} },
    });

    for (const bytes of store.values()) {
      expect(bytesToUtf8(bytes)).not.toContain('Top secret text');
    }

    const devB = new MemoryLocalAdapter();
    const resB = await engine.syncVault({
      session,
      local: devB,
      state: { vaultId: session.vaultId, folderId, fileMap: {} },
    });
    expect(resB.report.downloadedNotes).toBe(1);
    expect(devB.notes.get('n-dav-1')?.body).toBe(noteBody);
  });

  it('syncs encrypted vault over a private GitHub repository transport', async () => {
    const files = new Map<string, { sha: string; contentB64: string }>();
    let seq = 1;
    const mockGhFetcher: HttpFetcher = async (req) => {
      const url = new URL(req.url);
      const makeJson = (status: number, data: unknown) => {
        const bytes = new TextEncoder().encode(JSON.stringify(data));
        return {
          status,
          ok: status >= 200 && status < 300,
          headers: {},
          bytes,
          text: () => JSON.stringify(data),
          json: <T,>() => data as T,
        };
      };

      if (url.pathname === '/repos/alice/vault-repo') return makeJson(200, { id: 1 });
      const blobMatch = url.pathname.match(/\/git\/blobs\/(.+)$/);
      if (blobMatch?.[1]) {
        const entry = Array.from(files.values()).find((f) => f.sha === blobMatch[1]);
        return entry ? makeJson(200, { content: entry.contentB64 }) : makeJson(404, {});
      }
      const contentsPrefix = '/repos/alice/vault-repo/contents/';
      if (url.pathname.startsWith(contentsPrefix)) {
        const path = url.pathname.slice(contentsPrefix.length);
        if (req.method === 'GET') {
          if (files.has(path)) {
            const f = files.get(path)!;
            return makeJson(200, { name: path.split('/').pop(), path, sha: f.sha, content: f.contentB64 });
          }
          const dirPrefix = `${path}/`;
          const children = Array.from(files.entries())
            .filter(([k]) => k.startsWith(dirPrefix))
            .map(([k, v]) => ({ name: k.slice(dirPrefix.length), path: k, sha: v.sha, type: 'file' }));
          return children.length ? makeJson(200, children) : makeJson(404, {});
        }
        if (req.method === 'PUT') {
          const parsed = JSON.parse(String(req.body)) as { content: string };
          const sha = `sha-${seq++}`;
          files.set(path, { sha, contentB64: parsed.content });
          return makeJson(200, { content: { sha } });
        }
      }
      return makeJson(404, {});
    };

    const transport = new GitHubRepoTransport({
      repo: 'alice/vault-repo',
      token: 'ghp_test',
      fetcher: mockGhFetcher,
    });
    const engine = new EncryptedDriveSyncEngine(transport);
    const { folderId, session } = await engine.initOrUnlockRemoteVault('gh-pass', {
      iterations: TEST_ITER,
    });
    const devA = new MemoryLocalAdapter();
    const noteBody = '# GitHub Synced Note';
    const nRes = createNoteMeta(devA.tree, {
      id: 'n-gh-1',
      title: 'GitHub Synced Note',
      contentHash: await computeSha256Hex(noteBody),
    });
    devA.tree = nRes.tree;
    await devA.writeNote(devA.tree, { meta: nRes.note, body: noteBody });

    await engine.syncVault({
      session,
      local: devA,
      state: { vaultId: session.vaultId, folderId, fileMap: {} },
    });

    const devB = new MemoryLocalAdapter();
    const resB = await engine.syncVault({
      session,
      local: devB,
      state: { vaultId: session.vaultId, folderId, fileMap: {} },
    });
    expect(resB.report.downloadedNotes).toBe(1);
    expect(devB.notes.get('n-gh-1')?.body).toBe(noteBody);
  });
});
