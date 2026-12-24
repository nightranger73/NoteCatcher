import { bytesToBase64, utf8ToBytes } from '@notecatcher/crypto';
import { defaultHttpFetcher, type HttpFetcher } from './http.ts';
import type { DriveChangeEntry, DriveFileEntry, DriveTransport } from './types.ts';

export interface WebDavConfig {
  baseUrl: string;
  username: string;
  password: string;
  fetcher?: HttpFetcher;
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getlastmodified/>
    <d:getcontenttype/>
  </d:prop>
</d:propfind>`;

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function parsePropfindResponses(xml: string, folderPath: string): DriveFileEntry[] {
  const entries: DriveFileEntry[] = [];
  const normalizedFolder = folderPath.replace(/\/+$/, '');
  const responseRegex = /<(?:[A-Za-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi;

  for (const match of xml.matchAll(responseRegex)) {
    const block = match[1] ?? '';
    const hrefMatch = block.match(/<(?:[A-Za-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?href>/i);
    if (!hrefMatch?.[1]) continue;

    let href = hrefMatch[1].trim();
    try {
      if (/^https?:\/\//i.test(href)) {
        href = new URL(href).pathname;
      }
      href = decodeURIComponent(href);
    } catch {
      // keep raw href
    }

    const cleanHref = href.replace(/\/+$/, '');
    // Skip the directory itself or collection entries
    if (cleanHref.endsWith(normalizedFolder) && cleanHref.length <= normalizedFolder.length + 1) {
      continue;
    }
    if (/<(?:[A-Za-z0-9_-]+:)?collection\b/i.test(block)) {
      continue;
    }

    const name = cleanHref.split('/').pop() ?? '';
    if (!name) continue;

    const modMatch = block.match(
      /<(?:[A-Za-z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?getlastmodified>/i,
    );
    const mimeMatch = block.match(
      /<(?:[A-Za-z0-9_-]+:)?getcontenttype\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?getcontenttype>/i,
    );

    entries.push({
      id: `${normalizedFolder}/${encodeURIComponent(name)}`,
      name,
      mimeType: mimeMatch?.[1]?.trim() || 'application/octet-stream',
      modifiedTime: modMatch?.[1]?.trim(),
    });
  }

  return entries;
}

/**
 * Zero-MFA WebDAV transport compatible with Nextcloud, Koofr, kDrive, pCloud, Box,
 * Synology/TrueNAS NAS, or any standard WebDAV endpoint.
 */
export class WebDavTransport implements DriveTransport {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly fetcher: HttpFetcher;

  constructor(config: WebDavConfig) {
    this.baseUrl = trimTrailingSlash(config.baseUrl.trim());
    this.authHeader = `Basic ${bytesToBase64(utf8ToBytes(`${config.username}:${config.password}`))}`;
    this.fetcher = config.fetcher ?? defaultHttpFetcher;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: this.authHeader,
      ...extra,
    };
  }

  private folderUrl(folderName: string): string {
    return `${this.baseUrl}/${encodeURIComponent(folderName)}`;
  }

  private fileUrl(fileId: string): string {
    if (/^https?:\/\//i.test(fileId)) return fileId;
    const clean = fileId.replace(/^\/+/, '');
    return `${this.baseUrl}/${clean}`;
  }

  async findOrCreateVaultFolder(folderName: string): Promise<string> {
    const url = this.folderUrl(folderName);
    const res = await this.fetcher({
      method: 'MKCOL',
      url,
      headers: this.headers(),
    });
    // 201 Created, 405 Method Not Allowed (already exists), 301/200 OK
    if (res.status === 201 || res.status === 405 || res.status === 200 || res.status === 204) {
      return encodeURIComponent(folderName);
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV authentication failed (${res.status}): check username and password`);
    }
    throw new Error(`WebDAV folder setup failed (${res.status})`);
  }

  async listFiles(folderId: string): Promise<DriveFileEntry[]> {
    const url = `${this.fileUrl(folderId)}/`;
    const res = await this.fetcher({
      method: 'PROPFIND',
      url,
      headers: this.headers({
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      }),
      body: PROPFIND_BODY,
    });
    if (res.status === 404) return [];
    if (res.status !== 207 && !res.ok) {
      throw new Error(`WebDAV list failed (${res.status})`);
    }
    return parsePropfindResponses(res.text(), folderId);
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    const res = await this.fetcher({
      method: 'GET',
      url: this.fileUrl(fileId),
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`WebDAV download failed (${res.status})`);
    }
    return res.bytes;
  }

  async uploadBytes(params: {
    folderId: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<DriveFileEntry> {
    const fileId = params.existingFileId ?? `${params.folderId}/${encodeURIComponent(params.name)}`;
    const mimeType = params.mimeType ?? 'application/octet-stream';
    const res = await this.fetcher({
      method: 'PUT',
      url: this.fileUrl(fileId),
      headers: this.headers({ 'Content-Type': mimeType }),
      body: params.bytes,
    });
    if (!res.ok && res.status !== 201 && res.status !== 204) {
      throw new Error(`WebDAV upload failed (${res.status})`);
    }
    return {
      id: fileId,
      name: params.name,
      mimeType,
      modifiedTime: new Date().toISOString(),
    };
  }

  async deleteFile(fileId: string): Promise<void> {
    const res = await this.fetcher({
      method: 'DELETE',
      url: this.fileUrl(fileId),
      headers: this.headers(),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`WebDAV delete failed (${res.status})`);
    }
  }

  async getStartPageToken(): Promise<string> {
    return String(Date.now());
  }

  async listChanges(pageToken: string): Promise<{
    changes: DriveChangeEntry[];
    newStartPageToken: string;
  }> {
    return { changes: [], newStartPageToken: pageToken };
  }
}
