import type { DriveChangeEntry, DriveFileEntry, DriveTransport } from './types.ts';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class GoogleDriveApiTransport implements DriveTransport {
  private readonly getAccessToken: () => Promise<string>;

  constructor(getAccessToken: () => Promise<string>) {
    this.getAccessToken = getAccessToken;
  }

  private async authHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
    const token = await this.getAccessToken();
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  async findOrCreateVaultFolder(folderName: string): Promise<string> {
    const escaped = folderName.replace(/'/g, "\\'");
    const q = encodeURIComponent(
      `name = '${escaped}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
    );
    const listRes = await fetch(
      `${DRIVE_API_BASE}/files?q=${q}&fields=files(id,name,mimeType)&pageSize=5`,
      { headers: await this.authHeaders() },
    );
    if (!listRes.ok) {
      throw new Error(`Drive folder lookup failed (${listRes.status})`);
    }
    const data = (await listRes.json()) as { files?: DriveFileEntry[] };
    if (data.files && data.files[0]) {
      return data.files[0].id;
    }

    const createRes = await fetch(`${DRIVE_API_BASE}/files?fields=id,name,mimeType`, {
      method: 'POST',
      headers: await this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: folderName,
        mimeType: FOLDER_MIME,
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Drive folder creation failed (${createRes.status})`);
    }
    const created = (await createRes.json()) as DriveFileEntry;
    return created.id;
  }

  async listFiles(folderId: string): Promise<DriveFileEntry[]> {
    const all: DriveFileEntry[] = [];
    let pageToken: string | undefined;

    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
      const url = new URL(`${DRIVE_API_BASE}/files`);
      url.searchParams.set('q', decodeURIComponent(q));
      url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,modifiedTime,trashed)');
      url.searchParams.set('pageSize', '500');
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await fetch(url.toString(), { headers: await this.authHeaders() });
      if (!res.ok) {
        throw new Error(`Drive listFiles failed (${res.status})`);
      }
      const data = (await res.json()) as { files?: DriveFileEntry[]; nextPageToken?: string };
      if (data.files) all.push(...data.files);
      pageToken = data.nextPageToken;
    } while (pageToken);

    return all;
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: await this.authHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Drive download failed (${res.status})`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async uploadBytes(params: {
    folderId: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<DriveFileEntry> {
    const mimeType = params.mimeType ?? 'application/octet-stream';

    if (params.existingFileId) {
      const payload = new Uint8Array(params.bytes.byteLength);
      payload.set(params.bytes);
      const res = await fetch(
        `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(params.existingFileId)}?uploadType=media&fields=id,name,mimeType,modifiedTime`,
        {
          method: 'PATCH',
          headers: await this.authHeaders({ 'Content-Type': mimeType }),
          body: payload,
        },
      );
      if (!res.ok) {
        throw new Error(`Drive update failed (${res.status})`);
      }
      return (await res.json()) as DriveFileEntry;
    }

    const boundary = `notecatcher_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const metadata = JSON.stringify({
      name: params.name,
      parents: [params.folderId],
      mimeType,
    });

    const enc = new TextEncoder();
    const part1 = enc.encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    );
    const part3 = enc.encode(`\r\n--${boundary}--`);

    const combined = new Uint8Array(part1.byteLength + params.bytes.byteLength + part3.byteLength);
    combined.set(part1, 0);
    combined.set(params.bytes, part1.byteLength);
    combined.set(part3, part1.byteLength + params.bytes.byteLength);

    const res = await fetch(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime`,
      {
        method: 'POST',
        headers: await this.authHeaders({
          'Content-Type': `multipart/related; boundary=${boundary}`,
        }),
        body: combined,
      },
    );
    if (!res.ok) {
      throw new Error(`Drive multipart upload failed (${res.status})`);
    }
    return (await res.json()) as DriveFileEntry;
  }

  async deleteFile(fileId: string): Promise<void> {
    const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: await this.authHeaders(),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Drive delete failed (${res.status})`);
    }
  }

  async getStartPageToken(): Promise<string> {
    const res = await fetch(`${DRIVE_API_BASE}/changes/startPageToken`, {
      headers: await this.authHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Drive getStartPageToken failed (${res.status})`);
    }
    const data = (await res.json()) as { startPageToken: string };
    return data.startPageToken;
  }

  async listChanges(pageToken: string): Promise<{
    changes: DriveChangeEntry[];
    newStartPageToken: string;
  }> {
    const changes: DriveChangeEntry[] = [];
    let currentToken = pageToken;
    let newStartPageToken = pageToken;

    while (true) {
      const url = new URL(`${DRIVE_API_BASE}/changes`);
      url.searchParams.set('pageToken', currentToken);
      url.searchParams.set(
        'fields',
        'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,modifiedTime,trashed))',
      );
      const res = await fetch(url.toString(), { headers: await this.authHeaders() });
      if (!res.ok) {
        throw new Error(`Drive listChanges failed (${res.status})`);
      }
      const data = (await res.json()) as {
        changes?: DriveChangeEntry[];
        nextPageToken?: string;
        newStartPageToken?: string;
      };
      if (data.changes) changes.push(...data.changes);
      if (data.nextPageToken) {
        currentToken = data.nextPageToken;
      } else {
        newStartPageToken = data.newStartPageToken ?? currentToken;
        break;
      }
    }

    return { changes, newStartPageToken };
  }
}
