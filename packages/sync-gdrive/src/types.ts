import type { NoteDocument, VaultTreeState } from '@notecatcher/core';

export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEFAULT_VAULT_FOLDER_NAME = 'NoteCatcher_Vault';

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // epoch ms
  scope: string;
  tokenType: string;
}

export interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  trashed?: boolean;
}

export interface DriveChangeEntry {
  fileId: string;
  removed?: boolean;
  file?: DriveFileEntry;
}

export interface DriveTransport {
  findOrCreateVaultFolder(folderName: string): Promise<string>;
  listFiles(folderId: string): Promise<DriveFileEntry[]>;
  downloadBytes(fileId: string): Promise<Uint8Array>;
  uploadBytes(params: {
    folderId: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<DriveFileEntry>;
  deleteFile(fileId: string): Promise<void>;
  getStartPageToken(): Promise<string>;
  listChanges(pageToken: string): Promise<{
    changes: DriveChangeEntry[];
    newStartPageToken: string;
  }>;
}

export interface SyncLocalAdapter {
  loadTree(): Promise<VaultTreeState>;
  saveTree(tree: VaultTreeState): Promise<void>;
  readNote(tree: VaultTreeState, noteId: string): Promise<NoteDocument | null>;
  writeNote(tree: VaultTreeState, doc: NoteDocument): Promise<void>;
  readAsset(filename: string): Promise<Uint8Array | null>;
  writeAsset(filename: string, bytes: Uint8Array): Promise<void>;
}

export interface SyncedItemRecord {
  driveFileId: string;
  hash: string;
  updatedAt: string;
}

export interface SyncState {
  vaultId: string;
  folderId: string;
  startPageToken?: string;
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
