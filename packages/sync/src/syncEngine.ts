import {
  computeSha256Hex,
  createEmptyTree,
  createNoteMeta,
  extractAssetRefs,
  generateId,
  nowIso,
  type NoteDocument,
  type NoteMeta,
  type TreeNode,
  type VaultTreeState,
} from '@notecatcher/core';
import {
  bytesToUtf8,
  changeVaultPassword,
  createVaultHeader,
  decryptFromBinary,
  encryptToBinary,
  unlockVault,
  utf8ToBytes,
  type VaultHeader,
  type VaultSession,
} from '@notecatcher/crypto';
import {
  DEFAULT_VAULT_PATH,
  type RemoteVaultTransport,
  type SyncLocalAdapter,
  type SyncReport,
  type SyncState,
} from './types.ts';

export const VAULT_HEADER_FILENAME = 'vault-header.json';
export const ENCRYPTED_TREE_FILENAME = 'tree.enc';

export function noteRemoteFilename(noteId: string): string {
  return `note-${noteId}.enc`;
}

export function assetRemoteFilename(assetFilename: string): string {
  return `asset-${assetFilename}.enc`;
}

export class EncryptedCloudSyncEngine {
  private readonly transport: RemoteVaultTransport;
  private readonly basePath: string;

  constructor(transport: RemoteVaultTransport, basePath = DEFAULT_VAULT_PATH) {
    this.transport = transport;
    this.basePath = basePath;
  }

  async initOrUnlockRemoteVault(
    password: string,
    options?: { iterations?: number },
  ): Promise<{ vaultRoot: string; header: VaultHeader; session: VaultSession; created: boolean }> {
    const vaultRoot = await this.transport.ensureVaultRoot(this.basePath);
    const files = await this.transport.listFiles(vaultRoot);
    const headerFile = files.find((f) => f.name === VAULT_HEADER_FILENAME);

    if (headerFile) {
      const raw = await this.transport.downloadBytes(headerFile.id);
      const header = JSON.parse(bytesToUtf8(raw)) as VaultHeader;
      const session = await unlockVault(header, password);
      return { vaultRoot, header, session, created: false };
    }

    const { header, session } = await createVaultHeader(password, options);
    await this.transport.uploadBytes({
      vaultRoot,
      name: VAULT_HEADER_FILENAME,
      bytes: utf8ToBytes(JSON.stringify(header, null, 2)),
      mimeType: 'application/json',
    });

    return { vaultRoot, header, session, created: true };
  }

  async rotateRemotePassword(
    vaultRoot: string,
    currentPassword: string,
    newPassword: string,
    options?: { iterations?: number },
  ): Promise<{ header: VaultHeader; session: VaultSession }> {
    const files = await this.transport.listFiles(vaultRoot);
    const headerFile = files.find((f) => f.name === VAULT_HEADER_FILENAME);
    if (!headerFile) {
      throw new Error('Remote vault header not found');
    }
    const raw = await this.transport.downloadBytes(headerFile.id);
    const existing = JSON.parse(bytesToUtf8(raw)) as VaultHeader;
    const rotated = await changeVaultPassword(existing, currentPassword, newPassword, options);

    await this.transport.uploadBytes({
      vaultRoot,
      name: VAULT_HEADER_FILENAME,
      bytes: utf8ToBytes(JSON.stringify(rotated.header, null, 2)),
      existingFileId: headerFile.id,
      mimeType: 'application/json',
    });

    return rotated;
  }

  async fetchRemoteTree(
    session: VaultSession,
    vaultRoot: string,
  ): Promise<{ tree: VaultTreeState | null; remoteFileId?: string }> {
    const files = await this.transport.listFiles(vaultRoot);
    const treeFile = files.find((f) => f.name === ENCRYPTED_TREE_FILENAME);
    if (!treeFile) return { tree: null };

    const encBytes = await this.transport.downloadBytes(treeFile.id);
    const { plaintext } = await decryptFromBinary(session, encBytes, {
      itemId: 'tree',
      itemType: 'tree',
    });
    return {
      tree: JSON.parse(bytesToUtf8(plaintext)) as VaultTreeState,
      remoteFileId: treeFile.id,
    };
  }

  async syncVault(params: {
    session: VaultSession;
    local: SyncLocalAdapter;
    state: SyncState;
    deviceName?: string;
  }): Promise<{ state: SyncState; report: SyncReport; mergedTree: VaultTreeState }> {
    const { session, local, state } = params;
    const deviceName = params.deviceName ?? 'device';
    const vaultRoot = state.vaultRoot || (await this.transport.ensureVaultRoot(this.basePath));

    const remoteFiles = await this.transport.listFiles(vaultRoot);
    const remoteByName = new Map(remoteFiles.map((f) => [f.name, f]));

    const localTree = await local.loadTree();
    let remoteTree: VaultTreeState | null = null;
    const treeEntry = remoteByName.get(ENCRYPTED_TREE_FILENAME);

    if (treeEntry) {
      const encBytes = await this.transport.downloadBytes(treeEntry.id);
      const { plaintext } = await decryptFromBinary(session, encBytes, {
        itemId: 'tree',
        itemType: 'tree',
      });
      remoteTree = JSON.parse(bytesToUtf8(plaintext)) as VaultTreeState;
    }

    const nextFileMap = { ...state.fileMap };
    const mergedNodes: Record<string, TreeNode> = {};
    const mergedAssets = { ...(remoteTree?.assets ?? {}), ...localTree.assets };

    const allNodeIds = new Set<string>([
      ...Object.keys(localTree.nodes),
      ...Object.keys(remoteTree?.nodes ?? {}),
    ]);

    const notesToDownload: NoteMeta[] = [];
    const notesToUpload: NoteMeta[] = [];
    const notesToRelocateLocally: NoteMeta[] = [];
    const conflicts: string[] = [];

    for (const id of allNodeIds) {
      const localNode = localTree.nodes[id];
      const remoteNode = remoteTree?.nodes[id];

      if (localNode && !remoteNode) {
        mergedNodes[id] = localNode;
        if (localNode.type === 'note' && !localNode.deletedAt) {
          notesToUpload.push(localNode);
        }
        continue;
      }

      if (!localNode && remoteNode) {
        mergedNodes[id] = remoteNode;
        if (remoteNode.type === 'note' && !remoteNode.deletedAt) {
          notesToDownload.push(remoteNode);
        }
        continue;
      }

      if (localNode && remoteNode) {
        if (localNode.type === 'folder' || remoteNode.type === 'folder') {
          mergedNodes[id] =
            localNode.updatedAt >= remoteNode.updatedAt ? localNode : remoteNode;
          continue;
        }

        const baseRecord = state.fileMap[id];
        const localChanged = !baseRecord || localNode.contentHash !== baseRecord.hash;
        const remoteChanged = !baseRecord || remoteNode.contentHash !== baseRecord.hash;

        // If either side deleted the note more recently, preserve deletion (tombstone)
        if (localNode.deletedAt || remoteNode.deletedAt) {
          const winner = localNode.updatedAt >= remoteNode.updatedAt ? localNode : remoteNode;
          mergedNodes[id] = winner;
          if (!winner.deletedAt) {
            if (winner === remoteNode) notesToDownload.push(remoteNode);
            else notesToUpload.push(localNode);
          }
          continue;
        }

        if (
          localChanged &&
          remoteChanged &&
          localNode.contentHash !== remoteNode.contentHash
        ) {
          mergedNodes[id] = remoteNode;
          notesToDownload.push(remoteNode);

          const localDoc = await local.readNote(localTree, id);
          if (localDoc) {
            const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
            const conflictId = generateId();
            const conflictMeta: NoteMeta = {
              ...localNode,
              id: conflictId,
              title: `${localNode.title} (conflict ${stamp} - ${deviceName})`,
              updatedAt: nowIso(),
            };
            mergedNodes[conflictId] = conflictMeta;
            await local.writeNote(
              { ...localTree, nodes: mergedNodes },
              { meta: conflictMeta, body: localDoc.body },
            );
            notesToUpload.push(conflictMeta);
            conflicts.push(conflictMeta.title);
          }
        } else if (remoteChanged && !localChanged) {
          mergedNodes[id] = remoteNode;
          notesToDownload.push(remoteNode);
        } else if (localChanged && !remoteChanged) {
          mergedNodes[id] = localNode;
          notesToUpload.push(localNode);
        } else {
          const winner = localNode.updatedAt >= remoteNode.updatedAt ? localNode : remoteNode;
          mergedNodes[id] = winner;
          // If title or folder changed remotely without content change, relocate local .md file
          if (
            winner === remoteNode &&
            (localNode.title !== remoteNode.title || localNode.parentId !== remoteNode.parentId)
          ) {
            notesToRelocateLocally.push(remoteNode);
          }
        }
      }
    }

    const mergedTree: VaultTreeState = {
      schemaVersion: 1,
      updatedAt: nowIso(),
      nodes: mergedNodes,
      assets: mergedAssets,
    };

    let downloadedNotes = 0;
    let uploadedNotes = 0;
    let downloadedAssets = 0;
    let uploadedAssets = 0;

    for (const noteMeta of notesToDownload) {
      const fileName = noteRemoteFilename(noteMeta.id);
      const entry = remoteByName.get(fileName);
      if (!entry) continue;

      const encBytes = await this.transport.downloadBytes(entry.id);
      const { plaintext } = await decryptFromBinary(session, encBytes, {
        itemId: noteMeta.id,
        itemType: 'note',
      });
      const doc = JSON.parse(bytesToUtf8(plaintext)) as NoteDocument;
      await local.writeNote(mergedTree, { meta: noteMeta, body: doc.body });

      nextFileMap[noteMeta.id] = {
        remoteId: entry.id,
        hash: noteMeta.contentHash,
        updatedAt: noteMeta.updatedAt,
      };
      downloadedNotes++;

      for (const assetName of extractAssetRefs(doc.body)) {
        const existingLocal = await local.readAsset(assetName);
        if (!existingLocal) {
          const remoteAsset = remoteByName.get(assetRemoteFilename(assetName));
          if (remoteAsset) {
            const encAsset = await this.transport.downloadBytes(remoteAsset.id);
            const { plaintext: imgBytes } = await decryptFromBinary(session, encAsset, {
              itemId: assetName,
              itemType: 'asset',
            });
            await local.writeAsset(assetName, imgBytes);
            downloadedAssets++;
          }
        }
      }
    }

    for (const noteMeta of notesToUpload) {
      const doc = await local.readNote(mergedTree, noteMeta.id);
      if (!doc) continue;

      const contentHash = noteMeta.contentHash || (await computeSha256Hex(doc.body));
      noteMeta.contentHash = contentHash;
      mergedTree.nodes[noteMeta.id] = noteMeta;

      for (const assetName of extractAssetRefs(doc.body)) {
        const remoteAssetName = assetRemoteFilename(assetName);
        if (!remoteByName.has(remoteAssetName)) {
          const imgBytes = await local.readAsset(assetName);
          if (imgBytes) {
            const encImg = await encryptToBinary(session, assetName, 'asset', imgBytes);
            const uploadedAsset = await this.transport.uploadBytes({
              vaultRoot,
              name: remoteAssetName,
              bytes: encImg,
            });
            remoteByName.set(remoteAssetName, uploadedAsset);
            uploadedAssets++;
          }
        }
      }

      const fileName = noteRemoteFilename(noteMeta.id);
      const existingRemote = remoteByName.get(fileName);
      const encNote = await encryptToBinary(
        session,
        noteMeta.id,
        'note',
        utf8ToBytes(JSON.stringify({ meta: noteMeta, body: doc.body })),
      );
      const uploaded = await this.transport.uploadBytes({
        vaultRoot,
        name: fileName,
        bytes: encNote,
        existingFileId: existingRemote?.id,
      });
      remoteByName.set(fileName, uploaded);
      nextFileMap[noteMeta.id] = {
        remoteId: uploaded.id,
        hash: contentHash,
        updatedAt: noteMeta.updatedAt,
      };
      uploadedNotes++;
    }

    // Relocate local .md files whose title or parent folder changed remotely
    for (const noteMeta of notesToRelocateLocally) {
      const doc = await local.readNote(localTree, noteMeta.id);
      if (doc) {
        await local.writeNote(mergedTree, { meta: noteMeta, body: doc.body });
      }
    }

    // Remove deleted notes from BOTH local disk and remote Dropbox storage (tombstone stays in tree.enc)
    for (const node of Object.values(mergedTree.nodes)) {
      if (node.type !== 'note' || !node.deletedAt) continue;
      if (local.deleteNote) {
        await local.deleteNote(localTree, node.id).catch(() => {});
      }
      const remoteEntry = remoteByName.get(noteRemoteFilename(node.id));
      if (remoteEntry) {
        await this.transport.deleteFile(remoteEntry.id).catch(() => {});
        remoteByName.delete(noteRemoteFilename(node.id));
      }
      delete nextFileMap[node.id];
    }

    // Garbage-collect orphaned image assets (only when every active note was successfully read)
    const activeNoteNodes = Object.values(mergedTree.nodes).filter(
      (n): n is NoteMeta => n.type === 'note' && !n.deletedAt,
    );
    const referencedAssets = new Set<string>();
    let allActiveNotesReadable = true;
    for (const noteMeta of activeNoteNodes) {
      const doc = await local.readNote(mergedTree, noteMeta.id);
      if (!doc) {
        allActiveNotesReadable = false;
        break;
      }
      for (const ref of extractAssetRefs(doc.body)) {
        referencedAssets.add(ref);
      }
    }
    if (allActiveNotesReadable) {
      const knownAssets = new Set<string>(Object.keys(mergedTree.assets));
      for (const entry of remoteFiles) {
        if (entry.name.startsWith('asset-') && entry.name.endsWith('.enc')) {
          knownAssets.add(entry.name.slice('asset-'.length, -'.enc'.length));
        }
      }
      for (const assetName of knownAssets) {
        if (referencedAssets.has(assetName)) continue;
        if (local.deleteAsset) {
          await local.deleteAsset(assetName).catch(() => {});
        }
        const remoteAsset = remoteByName.get(assetRemoteFilename(assetName));
        if (remoteAsset) {
          await this.transport.deleteFile(remoteAsset.id).catch(() => {});
          remoteByName.delete(assetRemoteFilename(assetName));
        }
        delete mergedTree.assets[assetName];
      }
    }

    await local.saveTree(mergedTree);
    const encTree = await encryptToBinary(
      session,
      'tree',
      'tree',
      utf8ToBytes(JSON.stringify(mergedTree)),
    );
    const uploadedTree = await this.transport.uploadBytes({
      vaultRoot,
      name: ENCRYPTED_TREE_FILENAME,
      bytes: encTree,
      existingFileId: treeEntry?.id,
    });
    nextFileMap['tree'] = {
      remoteId: uploadedTree.id,
      hash: await computeSha256Hex(JSON.stringify(mergedTree)),
      updatedAt: mergedTree.updatedAt,
    };

    const syncedAt = nowIso();
    return {
      state: {
        vaultId: session.vaultId,
        vaultRoot,
        lastSyncedAt: syncedAt,
        fileMap: nextFileMap,
      },
      report: {
        downloadedNotes,
        uploadedNotes,
        downloadedAssets,
        uploadedAssets,
        conflicts,
        syncedAt,
      },
      mergedTree,
    };
  }

  async uploadEncryptedClip(params: {
    session: VaultSession;
    vaultRoot: string;
    title: string;
    markdown: string;
    parentId?: string | null;
    sourceUrl?: string;
    tags?: string[];
    assets?: { filename: string; mimeType: string; bytes: Uint8Array; hash: string }[];
  }): Promise<{ noteId: string }> {
    const { session, vaultRoot } = params;
    const { tree: existingTree, remoteFileId: treeFileId } = await this.fetchRemoteTree(
      session,
      vaultRoot,
    );
    let tree = existingTree ?? createEmptyTree();

    const remoteFiles = await this.transport.listFiles(vaultRoot);
    const remoteByName = new Map(remoteFiles.map((f) => [f.name, f]));

    if (params.assets?.length) {
      for (const asset of params.assets) {
        const remoteName = assetRemoteFilename(asset.filename);
        if (!remoteByName.has(remoteName)) {
          const encAsset = await encryptToBinary(session, asset.filename, 'asset', asset.bytes);
          await this.transport.uploadBytes({
            vaultRoot,
            name: remoteName,
            bytes: encAsset,
          });
        }
        tree.assets[asset.filename] = {
          id: asset.filename,
          hash: asset.hash,
          filename: asset.filename,
          mimeType: asset.mimeType,
          size: asset.bytes.byteLength,
          createdAt: nowIso(),
        };
      }
    }

    const contentHash = await computeSha256Hex(params.markdown);
    const validParent =
      params.parentId && tree.nodes[params.parentId]?.type === 'folder' ? params.parentId : null;

    const { tree: nextTree, note } = createNoteMeta(tree, {
      title: params.title,
      parentId: validParent,
      sourceUrl: params.sourceUrl,
      tags: params.tags ?? ['web-clip'],
      contentHash,
    });
    tree = nextTree;

    const doc: NoteDocument = { meta: note, body: params.markdown };
    const encNote = await encryptToBinary(
      session,
      note.id,
      'note',
      utf8ToBytes(JSON.stringify(doc)),
    );
    await this.transport.uploadBytes({
      vaultRoot,
      name: noteRemoteFilename(note.id),
      bytes: encNote,
    });

    const encTree = await encryptToBinary(session, 'tree', 'tree', utf8ToBytes(JSON.stringify(tree)));
    await this.transport.uploadBytes({
      vaultRoot,
      name: ENCRYPTED_TREE_FILENAME,
      bytes: encTree,
      existingFileId: treeFileId,
    });

    return { noteId: note.id };
  }
}
