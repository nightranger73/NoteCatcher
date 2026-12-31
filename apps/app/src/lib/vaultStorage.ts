import {
  buildAssetFilename,
  computeSha256Hex,
  createEmptyTree,
  createFolder,
  createNoteMeta,
  extensionToMimeType,
  getRelativeFsPath,
  parseMarkdownNote,
  serializeMarkdownNote,
  type NoteDocument,
  type VaultTreeState,
} from '@notecatcher/core';
import { base64ToBytes, bytesToBase64 } from '@notecatcher/crypto';
import { getEnglishCatalog } from '@notecatcher/i18n';

export interface BridgeInfo {
  enabled: boolean;
  port: number;
  token: string;
  vaultDir: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

const LS_TREE_KEY = 'notecatcher:tree:v1';
const LS_NOTE_PREFIX = 'notecatcher:note:';
const LS_ASSET_PREFIX = 'notecatcher:asset:';
const TREE_FILE = '.notecatcher/tree.json';
const PATH_MAP_FILE = '.notecatcher/path-map.json';

export class LocalVaultStorage {
  private pathMap: Record<string, string> = {};
  private assetUrlCache = new Map<string, string>();

  async getBridgeInfo(): Promise<BridgeInfo> {
    if (isTauriRuntime()) {
      return tauriInvoke<BridgeInfo>('vault_get_info');
    }
    return {
      enabled: false,
      port: 41923,
      token: 'web-preview-mode',
      vaultDir: 'Browser Storage (localStorage)',
    };
  }

  async setVaultDir(path: string): Promise<string> {
    if (!isTauriRuntime()) return 'Browser Storage';
    this.assetUrlCache.clear();
    return tauriInvoke<string>('vault_set_dir', { path });
  }

  async loadTree(): Promise<VaultTreeState> {
    let raw: string | null = null;
    if (isTauriRuntime()) {
      raw = await tauriInvoke<string | null>('vault_read_text', { relativePath: TREE_FILE });
      const rawMap = await tauriInvoke<string | null>('vault_read_text', {
        relativePath: PATH_MAP_FILE,
      });
      if (rawMap) {
        try {
          this.pathMap = JSON.parse(rawMap) as Record<string, string>;
        } catch {
          this.pathMap = {};
        }
      }
    } else {
      raw = localStorage.getItem(LS_TREE_KEY);
    }

    if (raw) {
      try {
        return JSON.parse(raw) as VaultTreeState;
      } catch {
        // Fallback to seed vault below
      }
    }

    return this.createStarterVault();
  }

  async saveTree(tree: VaultTreeState): Promise<void> {
    const serialized = JSON.stringify(tree, null, 2);
    if (isTauriRuntime()) {
      await tauriInvoke<void>('vault_write_text', {
        relativePath: TREE_FILE,
        content: serialized,
      });
      await tauriInvoke<void>('vault_write_text', {
        relativePath: PATH_MAP_FILE,
        content: JSON.stringify(this.pathMap, null, 2),
      });
    } else {
      localStorage.setItem(LS_TREE_KEY, serialized);
    }
  }

  async readNoteBody(tree: VaultTreeState, noteId: string): Promise<NoteDocument | null> {
    const meta = tree.nodes[noteId];
    if (!meta || meta.type !== 'note') return null;

    let raw: string | null = null;
    if (isTauriRuntime()) {
      const knownPath = this.pathMap[noteId] ?? getRelativeFsPath(tree, noteId);
      raw = await tauriInvoke<string | null>('vault_read_text', { relativePath: knownPath });
      if (raw === null) {
        const computedPath = getRelativeFsPath(tree, noteId);
        if (computedPath !== knownPath) {
          raw = await tauriInvoke<string | null>('vault_read_text', { relativePath: computedPath });
        }
      }
    } else {
      raw = localStorage.getItem(`${LS_NOTE_PREFIX}${noteId}`);
    }

    if (raw === null) {
      return { meta, body: '' };
    }

    const parsed = parseMarkdownNote(raw, {
      id: meta.id,
      title: meta.title,
      parentId: meta.parentId,
    });
    return {
      meta: { ...meta, contentHash: meta.contentHash || parsed.meta.contentHash },
      body: parsed.body,
    };
  }

  async writeNote(tree: VaultTreeState, doc: NoteDocument): Promise<void> {
    const serialized = serializeMarkdownNote(doc);
    if (isTauriRuntime()) {
      const nextPath = getRelativeFsPath(tree, doc.meta.id);
      const prevPath = this.pathMap[doc.meta.id];
      if (prevPath && prevPath !== nextPath) {
        await tauriInvoke<void>('vault_delete_path', { relativePath: prevPath }).catch(() => {});
      }
      await tauriInvoke<void>('vault_write_text', {
        relativePath: nextPath,
        content: serialized,
      });
      this.pathMap[doc.meta.id] = nextPath;
      await tauriInvoke<void>('vault_write_text', {
        relativePath: PATH_MAP_FILE,
        content: JSON.stringify(this.pathMap, null, 2),
      });
    } else {
      localStorage.setItem(`${LS_NOTE_PREFIX}${doc.meta.id}`, serialized);
    }
  }

  async deleteNoteFile(noteId: string, fallbackTree?: VaultTreeState): Promise<void> {
    if (isTauriRuntime()) {
      let targetPath = this.pathMap[noteId];
      if (!targetPath && fallbackTree?.nodes[noteId]?.type === 'note') {
        try {
          targetPath = getRelativeFsPath(fallbackTree, noteId);
        } catch {
          targetPath = undefined;
        }
      }
      if (targetPath) {
        await tauriInvoke<void>('vault_delete_path', { relativePath: targetPath }).catch(() => {});
      }
      if (noteId in this.pathMap) {
        delete this.pathMap[noteId];
        await tauriInvoke<void>('vault_write_text', {
          relativePath: PATH_MAP_FILE,
          content: JSON.stringify(this.pathMap, null, 2),
        }).catch(() => {});
      }
    } else {
      localStorage.removeItem(`${LS_NOTE_PREFIX}${noteId}`);
    }
  }

  async deleteAssetFile(filename: string): Promise<void> {
    this.assetUrlCache.delete(filename);
    if (isTauriRuntime()) {
      await tauriInvoke<void>('vault_delete_path', {
        relativePath: `assets/${filename}`,
      }).catch(() => {});
    } else {
      localStorage.removeItem(`${LS_ASSET_PREFIX}${filename}`);
    }
  }

  async saveAssetBytes(bytes: Uint8Array, mimeType: string): Promise<{ filename: string; hash: string }> {
    const hash = await computeSha256Hex(bytes);
    const filename = buildAssetFilename(hash, mimeType);
    const b64 = bytesToBase64(bytes);

    if (isTauriRuntime()) {
      await tauriInvoke<string>('vault_write_asset_base64', {
        filename,
        base64Data: b64,
      });
    } else {
      localStorage.setItem(`${LS_ASSET_PREFIX}${filename}`, b64);
    }

    const dataUrl = `data:${mimeType};base64,${b64}`;
    this.assetUrlCache.set(filename, dataUrl);
    return { filename, hash };
  }

  async readAssetBytes(filename: string): Promise<Uint8Array | null> {
    let b64: string | null = null;
    if (isTauriRuntime()) {
      b64 = await tauriInvoke<string | null>('vault_read_asset_base64', { filename });
    } else {
      b64 = localStorage.getItem(`${LS_ASSET_PREFIX}${filename}`);
    }
    if (!b64) return null;
    return base64ToBytes(b64);
  }

  async resolveAssetDataUrl(filename: string): Promise<string | null> {
    const cached = this.assetUrlCache.get(filename);
    if (cached) return cached;

    let b64: string | null = null;
    if (isTauriRuntime()) {
      b64 = await tauriInvoke<string | null>('vault_read_asset_base64', { filename });
    } else {
      b64 = localStorage.getItem(`${LS_ASSET_PREFIX}${filename}`);
    }
    if (!b64) return null;

    const mime = extensionToMimeType(filename);
    const dataUrl = `data:${mime};base64,${b64}`;
    this.assetUrlCache.set(filename, dataUrl);
    return dataUrl;
  }

  private async createStarterVault(): Promise<VaultTreeState> {
    const en = getEnglishCatalog().app;
    let tree = createEmptyTree();
    const { tree: t1, folder: guideFolder } = createFolder(tree, { name: en.welcomeFolder });
    tree = t1;
    const { tree: t2 } = createFolder(tree, { name: en.clipsFolder });
    tree = t2;

    const welcomeBody = en.welcomeNoteBody;
    const contentHash = await computeSha256Hex(welcomeBody);
    const { tree: t3, note: welcomeNote } = createNoteMeta(tree, {
      title: en.welcomeNoteTitle,
      parentId: guideFolder.id,
      tags: ['guide', 'markdown'],
      contentHash,
    });
    tree = t3;

    await this.writeNote(tree, { meta: welcomeNote, body: welcomeBody });
    await this.saveTree(tree);
    return tree;
  }
}
