import { defaultHttpFetcher, type HttpFetcher } from './http.ts';
import type { RemoteFileEntry, RemoteVaultTransport } from './types.ts';

const DROPBOX_API_BASE = 'https://api.dropboxapi.com/2';
const DROPBOX_CONTENT_BASE = 'https://content.dropboxapi.com/2';

export interface DropboxTransportConfig {
  getAccessToken: () => Promise<string>;
  fetcher?: HttpFetcher;
}

interface DropboxListEntry {
  '.tag': 'file' | 'folder' | 'deleted';
  id?: string;
  name: string;
  path_lower?: string;
  path_display?: string;
  server_modified?: string;
}

interface DropboxListResp {
  entries: DropboxListEntry[];
  cursor: string;
  has_more: boolean;
}

/**
 * Dropbox requires HTTP header JSON values to escape non-ASCII characters as \uXXXX.
 */
function encodeDropboxApiArg(arg: Record<string, unknown>): string {
  return JSON.stringify(arg).replace(/[\u007f-\uffff]/g, (c) =>
    '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

function normalizeVaultRoot(basePath: string): string {
  const clean = basePath.replace(/^\/+|\/+$/g, '');
  return clean ? `/${clean}` : '';
}

/**
 * Encrypted Cloud Sync transport backed by Dropbox API v2 (App Folder scoped).
 * Works on Linux, Windows, Android, Firefox, and Chrome without redirect URIs or client secrets.
 */
export class DropboxVaultTransport implements RemoteVaultTransport {
  private readonly getAccessToken: () => Promise<string>;
  private readonly fetcher: HttpFetcher;

  constructor(config: DropboxTransportConfig) {
    this.getAccessToken = config.getAccessToken;
    this.fetcher = config.fetcher ?? defaultHttpFetcher;
  }

  private async authHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
    const token = await this.getAccessToken();
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  async ensureVaultRoot(_basePath: string): Promise<string> {
    // Store encrypted files directly in the isolated Dropbox App Folder root ("")
    // so no create_folder_v2 call is needed.
    const res = await this.fetcher({
      method: 'POST',
      url: `${DROPBOX_API_BASE}/files/list_folder`,
      headers: await this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: '', recursive: false, limit: 1 }),
    });
    if (res.ok) {
      return '';
    }
    if (res.status === 401) {
      throw new Error('Dropbox authorization expired or revoked. Please reconnect Dropbox.');
    }
    throw new Error(
      `Dropbox permission check failed (${res.status}): enable files.metadata.read, files.content.read, and files.content.write in Dropbox App Console -> Permissions -> Submit, then reconnect. (${res.text()})`,
    );
  }

  async listFiles(vaultRoot: string): Promise<RemoteFileEntry[]> {
    const path = normalizeVaultRoot(vaultRoot);
    const files: RemoteFileEntry[] = [];

    let res = await this.fetcher({
      method: 'POST',
      url: `${DROPBOX_API_BASE}/files/list_folder`,
      headers: await this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path, recursive: false }),
    });

    if (res.status === 409) {
      // Folder does not exist yet
      return [];
    }
    if (!res.ok) {
      throw new Error(`Dropbox list_folder failed (${res.status}): ${res.text()}`);
    }

    let data = res.json<DropboxListResp>();
    while (true) {
      for (const entry of data.entries) {
        if (entry['.tag'] !== 'file') continue;
        const filePath = entry.path_display || entry.path_lower || `${path}/${entry.name}`;
        files.push({
          id: filePath,
          name: entry.name,
          mimeType: entry.name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
          modifiedTime: entry.server_modified,
        });
      }
      if (!data.has_more) break;

      res = await this.fetcher({
        method: 'POST',
        url: `${DROPBOX_API_BASE}/files/list_folder/continue`,
        headers: await this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ cursor: data.cursor }),
      });
      if (!res.ok) {
        throw new Error(`Dropbox list_folder/continue failed (${res.status})`);
      }
      data = res.json<DropboxListResp>();
    }

    return files;
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    const res = await this.fetcher({
      method: 'POST',
      url: `${DROPBOX_CONTENT_BASE}/files/download`,
      headers: await this.authHeaders({
        'Dropbox-API-Arg': encodeDropboxApiArg({ path: fileId }),
      }),
    });
    if (!res.ok) {
      throw new Error(`Dropbox download failed (${res.status}): ${res.text()}`);
    }
    return res.bytes;
  }

  async uploadBytes(params: {
    vaultRoot: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<RemoteFileEntry> {
    const root = normalizeVaultRoot(params.vaultRoot);
    const targetPath = params.existingFileId || (root ? `${root}/${params.name}` : `/${params.name}`);

    const res = await this.fetcher({
      method: 'POST',
      url: `${DROPBOX_CONTENT_BASE}/files/upload`,
      headers: await this.authHeaders({
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': encodeDropboxApiArg({
          path: targetPath,
          mode: 'overwrite',
          autorename: false,
          mute: true,
        }),
      }),
      body: params.bytes,
    });
    if (!res.ok) {
      throw new Error(`Dropbox upload failed (${res.status}): ${res.text()}`);
    }
    return {
      id: targetPath,
      name: params.name,
      mimeType: params.mimeType ?? 'application/octet-stream',
      modifiedTime: new Date().toISOString(),
    };
  }

  async deleteFile(fileId: string): Promise<void> {
    const res = await this.fetcher({
      method: 'POST',
      url: `${DROPBOX_API_BASE}/files/delete_v2`,
      headers: await this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: fileId }),
    });
    if (!res.ok && res.status !== 409) {
      throw new Error(`Dropbox delete failed (${res.status})`);
    }
  }
}
