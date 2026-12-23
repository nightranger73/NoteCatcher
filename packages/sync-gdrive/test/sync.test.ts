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
  buildGoogleAuthUrl,
  generatePkcePair,
  type DriveChangeEntry,
  type DriveFileEntry,
  type DriveTransport,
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
});
