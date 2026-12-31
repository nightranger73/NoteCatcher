import type { NoteDocument, VaultTreeState } from '@notecatcher/core';

export const DEFAULT_VAULT_PATH = 'vault';

export interface RemoteFileEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
}

export interface RemoteVaultTransport {
  ensureVaultRoot(basePath: string): Promise<string>;
  listFiles(vaultRoot: string): Promise<RemoteFileEntry[]>;
  downloadBytes(fileId: string): Promise<Uint8Array>;
  uploadBytes(params: {
    vaultRoot: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<RemoteFileEntry>;
  deleteFile(fileId: string): Promise<void>;
}

export interface SyncLocalAdapter {
  loadTree(): Promise<VaultTreeState>;
  saveTree(tree: VaultTreeState): Promise<void>;
  readNote(tree: VaultTreeState, noteId: string): Promise<NoteDocument | null>;
  writeNote(tree: VaultTreeState, doc: NoteDocument): Promise<void>;
  deleteNote?(tree: VaultTreeState, noteId: string): Promise<void>;
  readAsset(filename: string): Promise<Uint8Array | null>;
  writeAsset(filename: string, bytes: Uint8Array): Promise<void>;
  deleteAsset?(filename: string): Promise<void>;
}

export interface SyncedItemRecord {
  remoteId: string;
  hash: string;
  updatedAt: string;
}

export interface SyncState {
  vaultId: string;
  vaultRoot: string;
  lastSyncedAt?: string;
  fileMap: Record<string, SyncedItemRecord>;
}

export interface SyncReport {
  downloadedNotes: number;
  uploadedNotes: number;
  downloadedAssets: number;
  uploadedAssets: number;
  conflicts: string[];
  syncedAt: string;
}
