import { base64ToBytes, bytesToBase64 } from '@notecatcher/crypto';
import { defaultHttpFetcher, type HttpFetcher } from './http.ts';
import type { DriveChangeEntry, DriveFileEntry, DriveTransport } from './types.ts';

export interface GitHubRepoConfig {
  /** Repository in "owner/repo" format */
  repo: string;
  /** Personal Access Token (Fine-Grained with Contents: Read & Write) */
  token: string;
  branch?: string;
  basePath?: string;
  fetcher?: HttpFetcher;
}

interface GitHubContentItem {
  name: string;
  path: string;
  sha: string;
  type: 'file' | 'dir';
}

const GITHUB_API = 'https://api.github.com';

/**
 * Zero-Google-Cloud E2EE transport backed by a private GitHub repository.
 * Only encrypted `.enc` blobs and `vault-header.json` are ever committed.
 */
export class GitHubRepoTransport implements DriveTransport {
  private readonly owner: string;
  private readonly repoName: string;
  private readonly branch: string;
  private readonly basePath: string;
  private readonly token: string;
  private readonly fetcher: HttpFetcher;
  private readonly shaByPath = new Map<string, string>();

  constructor(config: GitHubRepoConfig) {
    const parts = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').split('/');
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      throw new Error('GitHub repository must be in "owner/repo" format');
    }
    this.owner = parts[0];
    this.repoName = parts[1];
    this.branch = config.branch?.trim() || 'main';
    this.basePath = (config.basePath ?? 'vault').replace(/^\/+|\/+$/g, '');
    this.token = config.token.trim();
    this.fetcher = config.fetcher ?? defaultHttpFetcher;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    };
  }

  async findOrCreateVaultFolder(_folderName: string): Promise<string> {
    const res = await this.fetcher({
      method: 'GET',
      url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}`,
      headers: this.headers(),
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`GitHub authentication failed (${res.status}): check your Personal Access Token`);
    }
    if (res.status === 404) {
      throw new Error(`GitHub repository not found: ${this.owner}/${this.repoName}`);
    }
    if (!res.ok) {
      throw new Error(`GitHub repository check failed (${res.status})`);
    }
    return this.basePath;
  }

  async listFiles(folderId: string): Promise<DriveFileEntry[]> {
    const res = await this.fetcher({
      method: 'GET',
      url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}/contents/${folderId}?ref=${encodeURIComponent(this.branch)}`,
      headers: this.headers(),
    });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      throw new Error(`GitHub listFiles failed (${res.status})`);
    }
    const items = res.json<GitHubContentItem[]>();
    if (!Array.isArray(items)) return [];

    const files: DriveFileEntry[] = [];
    for (const item of items) {
      if (item.type !== 'file') continue;
      this.shaByPath.set(item.path, item.sha);
      files.push({
        id: item.path,
        name: item.name,
        mimeType: item.name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      });
    }
    return files;
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    let sha = this.shaByPath.get(fileId);
    if (!sha) {
      const metaRes = await this.fetcher({
        method: 'GET',
        url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}/contents/${fileId}?ref=${encodeURIComponent(this.branch)}`,
        headers: this.headers(),
      });
      if (!metaRes.ok) {
        throw new Error(`GitHub file lookup failed (${metaRes.status})`);
      }
      const meta = metaRes.json<{ sha: string; content?: string }>();
      sha = meta.sha;
      this.shaByPath.set(fileId, sha);
      if (meta.content) {
        return base64ToBytes(meta.content.replace(/\s+/g, ''));
      }
    }

    // Use Git Blob API so large encrypted image assets (>1 MB) download reliably
    const blobRes = await this.fetcher({
      method: 'GET',
      url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}/git/blobs/${sha}`,
      headers: this.headers(),
    });
    if (!blobRes.ok) {
      throw new Error(`GitHub blob download failed (${blobRes.status})`);
    }
    const blob = blobRes.json<{ content: string }>();
    return base64ToBytes(blob.content.replace(/\s+/g, ''));
  }

  async uploadBytes(params: {
    folderId: string;
    name: string;
    bytes: Uint8Array;
    existingFileId?: string;
    mimeType?: string;
  }): Promise<DriveFileEntry> {
    const filePath = params.existingFileId ?? `${params.folderId}/${params.name}`;
    let existingSha = this.shaByPath.get(filePath);

    if (!existingSha) {
      const checkRes = await this.fetcher({
        method: 'GET',
        url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}/contents/${filePath}?ref=${encodeURIComponent(this.branch)}`,
        headers: this.headers(),
      });
      if (checkRes.ok) {
        const meta = checkRes.json<{ sha?: string }>();
        if (meta.sha) existingSha = meta.sha;
      }
    }

    const bodyObj: Record<string, unknown> = {
      message: `sync: ${params.name}`,
      content: bytesToBase64(params.bytes),
      branch: this.branch,
    };
    if (existingSha) {
      bodyObj.sha = existingSha;
    }

    const res = await this.fetcher({
      method: 'PUT',
      url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}/contents/${filePath}`,
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(bodyObj),
    });
    if (!res.ok) {
      throw new Error(`GitHub upload failed (${res.status}): ${res.text()}`);
    }

    const created = res.json<{ content?: { sha?: string } }>();
    if (created.content?.sha) {
      this.shaByPath.set(filePath, created.content.sha);
    }

    return {
      id: filePath,
      name: params.name,
      mimeType: params.mimeType ?? 'application/octet-stream',
      modifiedTime: new Date().toISOString(),
    };
  }

  async deleteFile(fileId: string): Promise<void> {
    const sha = this.shaByPath.get(fileId);
    if (!sha) return;
    const res = await this.fetcher({
      method: 'DELETE',
      url: `${GITHUB_API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repoName)}/contents/${fileId}`,
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        message: `sync: delete ${fileId}`,
        sha,
        branch: this.branch,
      }),
    });
    if (res.ok) {
      this.shaByPath.delete(fileId);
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
