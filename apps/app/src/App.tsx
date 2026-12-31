import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  ExternalLink,
  Menu,
  Pencil,
  Printer,
  RefreshCw,
  Settings,
  Tag,
} from 'lucide-react';
import { decodeDataUri } from '@notecatcher/clipper-core';
import {
  collectSubtreeNotes,
  computeSha256Hex,
  createEmptyTree,
  createFolder,
  createNoteMeta,
  deleteNode,
  detectImageMimeType,
  extractAssetRefs,
  moveNode,
  nowIso,
  renameNode,
  searchNotes,
  type MoveNodePosition,
  type NodeId,
  type NoteDocument,
  type NoteMeta,
  type VaultTreeState,
} from '@notecatcher/core';
import { base64ToBytes } from '@notecatcher/crypto';
import { isTauriRuntime, LocalVaultStorage, type BridgeInfo } from './lib/vaultStorage.ts';
import { CloudSyncController } from './lib/cloudSyncController.ts';
import { exportNotesToPdf } from './lib/pdfExport.ts';
import { useI18n } from './lib/i18n.tsx';
import { TreeSidebar } from './components/TreeSidebar.tsx';
import { MarkdownEditor } from './components/MarkdownEditor.tsx';
import { MarkdownPreview } from './components/MarkdownPreview.tsx';
import { SettingsModal, type DesktopPrefs } from './components/SettingsModal.tsx';

interface ClipReceivedPayload {
  title: string;
  markdown: string;
  parentId?: string | null;
  sourceUrl?: string | null;
  tags?: string[] | null;
  assets?: { filename: string; mimeType: string; size?: number; base64?: string }[] | null;
}

export function App() {
  const { locale, intlTag, catalog, fmt } = useI18n();
  const tApp = catalog.app;
  const tSettings = catalog.settings;
  const tPdf = catalog.pdf;

  const storageRef = useRef<LocalVaultStorage>(new LocalVaultStorage());
  const syncRef = useRef<CloudSyncController>(new CloudSyncController());
  const [tree, setTree] = useState<VaultTreeState>(() => createEmptyTree());
  const [notesCache, setNotesCache] = useState<Record<NodeId, NoteDocument>>({});
  const [selectedNoteId, setSelectedNoteId] = useState<NodeId | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bridgeInfo, setBridgeInfo] = useState<BridgeInfo | null>(null);
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPrefs>({
    supported: false,
    minimizeToTray: true,
    autostart: false,
    startMinimized: false,
  });
  const [toast, setToast] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [titleDraft, setTitleDraft] = useState('');

  // Encrypted Dropbox Sync state
  const [customAppKey, setCustomAppKey] = useState(() => syncRef.current.getCustomAppKey());
  const [isAuthorized, setIsAuthorized] = useState(() => syncRef.current.isAuthorized());
  const [isAwaitingCode, setIsAwaitingCode] = useState(() => syncRef.current.isAwaitingCode());
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(() =>
    syncRef.current.getPendingAuthUrl(),
  );
  const [isUnlocked, setIsUnlocked] = useState(() => syncRef.current.isUnlocked());
  const [syncBusy, setSyncBusy] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(() =>
    syncRef.current.getLastSyncedAt(),
  );
  const [customSyncStatus, setCustomSyncStatus] = useState<string | null>(null);

  const syncStatus =
    customSyncStatus ?? (isAuthorized ? tSettings.statusConnectedLocked : tSettings.statusLocal);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const loadVault = useCallback(async () => {
    const storage = storageRef.current;
    const loadedTree = await storage.loadTree();
    setTree(loadedTree);

    const allNoteMetas = collectSubtreeNotes(loadedTree, null);
    const loadedDocs: Record<NodeId, NoteDocument> = {};
    for (const meta of allNoteMetas) {
      const doc = await storage.readNoteBody(loadedTree, meta.id);
      if (doc) loadedDocs[meta.id] = doc;
    }
    setNotesCache(loadedDocs);
    if (allNoteMetas[0]) {
      setSelectedNoteId((prev) => (prev && loadedDocs[prev] ? prev : allNoteMetas[0]!.id));
    }
    const info = await storage.getBridgeInfo();
    setBridgeInfo(info);
    if (isTauriRuntime()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const prefs = await invoke<DesktopPrefs>('desktop_get_prefs');
        setDesktopPrefs(prefs);
      } catch {
        // Ignore on unsupported mobile targets
      }
    }
  }, []);

  useEffect(() => {
    void loadVault();
  }, [loadVault]);

  // Listen for Android `notecatcher://pair?t=...` QR deep links delivered by MainActivity
  useEffect(() => {
    const win = window as unknown as {
      __NC_PENDING_PAIR_TOKEN__?: string;
      __NC_CONSUMED_PAIR_TOKEN__?: string;
      __NC_HANDLE_PAIR_TOKEN__?: (token: string) => void;
    };

    const handleIncomingPair = async (token: string) => {
      if (!token) return;
      win.__NC_CONSUMED_PAIR_TOKEN__ = token;
      setSettingsOpen(true);
      setIsAwaitingCode(false);
      setPendingAuthUrl(null);
      setSyncBusy(true);
      setCustomSyncStatus(tSettings.statusSyncing);
      try {
        await syncRef.current.importPairingToken(token);
        setCustomAppKey(syncRef.current.getCustomAppKey());
        setIsAuthorized(true);
        setIsAwaitingCode(false);
        setPendingAuthUrl(null);
        setCustomSyncStatus(tSettings.statusConnectedLocked);
        showToast(tSettings.dropboxAuthorizedMsg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : tSettings.dropboxAuthError;
        setCustomSyncStatus(msg);
        showToast(msg);
      } finally {
        setSyncBusy(false);
      }
    };

    const onEvent = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (typeof detail === 'string' && detail !== win.__NC_CONSUMED_PAIR_TOKEN__) {
        void handleIncomingPair(detail);
      }
    };

    win.__NC_HANDLE_PAIR_TOKEN__ = (token: string) => {
      void handleIncomingPair(token);
    };
    window.addEventListener('notecatcher-pair-token', onEvent);

    if (win.__NC_PENDING_PAIR_TOKEN__) {
      const queued = win.__NC_PENDING_PAIR_TOKEN__;
      delete win.__NC_PENDING_PAIR_TOKEN__;
      if (queued !== win.__NC_CONSUMED_PAIR_TOKEN__) {
        void handleIncomingPair(queued);
      }
    }

    return () => {
      window.removeEventListener('notecatcher-pair-token', onEvent);
      delete win.__NC_HANDLE_PAIR_TOKEN__;
    };
  }, [
    showToast,
    tSettings.dropboxAuthError,
    tSettings.dropboxAuthorizedMsg,
    tSettings.statusConnectedLocked,
    tSettings.statusSyncing,
  ]);

  // Restore saved Dropbox encryption session on startup and auto-sync periodically
  useEffect(() => {
    let intervalId: ReturnType<typeof setInterval> | undefined;
    void (async () => {
      const restored = await syncRef.current.restoreSavedSession();
      if (!restored) return;
      setIsUnlocked(true);
      try {
        const { report } = await syncRef.current.syncNow(storageRef.current);
        setLastSyncedAt(report.syncedAt);
        await loadVault();
        setCustomSyncStatus(
          fmt(tSettings.statusSyncedNotes, {
            down: report.downloadedNotes,
            up: report.uploadedNotes,
          }),
        );
      } catch {
        // Offline at startup — stay usable locally
      }
      intervalId = setInterval(() => {
        if (!syncRef.current.isUnlocked()) return;
        void syncRef.current
          .syncNow(storageRef.current)
          .then(async ({ report }) => {
            setLastSyncedAt(report.syncedAt);
            if (report.downloadedNotes > 0 || report.downloadedAssets > 0) {
              await loadVault();
            }
          })
          .catch(() => {});
      }, 5 * 60 * 1000);
    })();
    return () => {
      if (intervalId) clearInterval(intervalId);
    };
  }, [fmt, loadVault, tSettings.statusSyncedNotes]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      unlisten = await listen<ClipReceivedPayload>('notecatcher://clip-received', async (event) => {
        const payload = event.payload;
        const storage = storageRef.current;

        if (payload.assets?.length) {
          for (const asset of payload.assets) {
            if (asset.base64) {
              const bytes = base64ToBytes(asset.base64);
              await storage.saveAssetBytes(bytes, asset.mimeType);
            }
          }
        }

        const hash = await computeSha256Hex(payload.markdown);
        const receivedAt = nowIso();
        setTree((prevTree) => {
          const validParent =
            payload.parentId && prevTree.nodes[payload.parentId]?.type === 'folder'
              ? payload.parentId
              : null;
          const nextAssets = { ...prevTree.assets };
          if (payload.assets?.length) {
            for (const asset of payload.assets) {
              nextAssets[asset.filename] = {
                id: asset.filename,
                hash: asset.filename.split('.')[0] ?? asset.filename,
                filename: asset.filename,
                mimeType: asset.mimeType,
                size: asset.size ?? 0,
                createdAt: receivedAt,
              };
            }
          }
          const { tree: nextTree, note } = createNoteMeta(
            { ...prevTree, assets: nextAssets },
            {
              title: payload.title || tApp.webClipDefault,
              parentId: validParent,
              sourceUrl: payload.sourceUrl ?? undefined,
              tags: payload.tags ?? ['web-clip'],
              contentHash: hash,
            },
          );
          const doc: NoteDocument = { meta: note, body: payload.markdown };
          void storage.writeNote(nextTree, doc).then(() => storage.saveTree(nextTree));
          setNotesCache((prev) => ({ ...prev, [note.id]: doc }));
          setSelectedNoteId(note.id);
          return nextTree;
        });

        showToast(fmt(tApp.clipReceived, { title: payload.title }));
      });
    });
    return () => {
      unlisten?.();
    };
  }, [fmt, showToast, tApp.clipReceived, tApp.webClipDefault]);

  const activeNote = selectedNoteId ? notesCache[selectedNoteId] ?? null : null;

  useEffect(() => {
    setTitleDraft(activeNote?.meta.title ?? '');
  }, [activeNote?.meta.id, activeNote?.meta.title]);

  const persistNoteDebounced = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      if (!selectedNoteId) return;
      const now = nowIso();
      setNotesCache((prev) => {
        const current = prev[selectedNoteId];
        if (!current) return prev;
        const updatedDoc: NoteDocument = {
          meta: { ...current.meta, updatedAt: now },
          body: nextBody,
        };
        if (persistNoteDebounced.current) clearTimeout(persistNoteDebounced.current);
        persistNoteDebounced.current = setTimeout(async () => {
          const hash = await computeSha256Hex(nextBody);
          updatedDoc.meta.contentHash = hash;
          setTree((t) => {
            const existing = t.nodes[selectedNoteId];
            if (!existing || existing.type !== 'note') return t;
            const nextTree: VaultTreeState = {
              ...t,
              updatedAt: now,
              nodes: {
                ...t.nodes,
                [selectedNoteId]: { ...existing, updatedAt: now, contentHash: hash },
              },
            };
            void storageRef.current.writeNote(nextTree, updatedDoc).then(() =>
              storageRef.current.saveTree(nextTree),
            );
            return nextTree;
          });
        }, 350);

        return { ...prev, [selectedNoteId]: updatedDoc };
      });
    },
    [selectedNoteId],
  );

  const handleCreateFolder = async (parentId: NodeId | null) => {
    const { tree: nextTree } = createFolder(tree, { name: tApp.newFolder, parentId });
    setTree(nextTree);
    await storageRef.current.saveTree(nextTree);
  };

  const handleCreateNote = async (parentId: NodeId | null) => {
    const body = `# ${tApp.newNote}\n\n`;
    const hash = await computeSha256Hex(body);
    const { tree: nextTree, note } = createNoteMeta(tree, {
      title: tApp.newNote,
      parentId,
      contentHash: hash,
    });
    const doc: NoteDocument = { meta: note, body };
    setTree(nextTree);
    setNotesCache((prev) => ({ ...prev, [note.id]: doc }));
    setSelectedNoteId(note.id);
    setEditMode(true);
    await storageRef.current.writeNote(nextTree, doc);
    await storageRef.current.saveTree(nextTree);
  };

  const handleRenameNode = async (id: NodeId, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const current = tree.nodes[id];
    if (!current) return;
    const currentName = current.type === 'folder' ? current.name : current.title;
    if (currentName === trimmed) return;

    const nextTree = renameNode(tree, id, trimmed);
    setTree(nextTree);
    const node = nextTree.nodes[id];
    if (node?.type === 'note') {
      const doc = notesCache[id];
      if (doc) {
        const updatedDoc: NoteDocument = { ...doc, meta: node };
        setNotesCache((prev) => ({ ...prev, [id]: updatedDoc }));
        await storageRef.current.writeNote(nextTree, updatedDoc);
      }
    } else if (node?.type === 'folder') {
      const affectedNotes = collectSubtreeNotes(nextTree, id);
      for (const noteMeta of affectedNotes) {
        const doc = notesCache[noteMeta.id];
        if (doc) {
          await storageRef.current.writeNote(nextTree, { ...doc, meta: noteMeta });
        }
      }
    }
    await storageRef.current.saveTree(nextTree);
  };

  const commitActiveTitleRename = () => {
    if (!activeNote) return;
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(activeNote.meta.title);
      return;
    }
    setTitleDraft(trimmed);
    if (trimmed !== activeNote.meta.title) {
      void handleRenameNode(activeNote.meta.id, trimmed);
    }
  };

  const handleDeleteNode = async (id: NodeId) => {
    const prevTree = tree;
    const { tree: deletedTree, affectedIds } = deleteNode(prevTree, id, { soft: true });
    const affectedSet = new Set(affectedIds);

    // Delete local .md files for every affected note (empty ancestor folders are pruned automatically)
    for (const targetId of affectedIds) {
      if (prevTree.nodes[targetId]?.type === 'note') {
        await storageRef.current.deleteNoteFile(targetId, prevTree);
      }
    }

    // Remove deleted notes from in-memory cache
    const remainingDocs: NoteDocument[] = [];
    const nextCache: Record<NodeId, NoteDocument> = {};
    for (const [noteId, doc] of Object.entries(notesCache)) {
      if (!affectedSet.has(noteId)) {
        nextCache[noteId] = doc;
        remainingDocs.push(doc);
      }
    }
    setNotesCache(nextCache);

    // Delete local image assets that are no longer referenced by any remaining active note
    const referencedAssets = new Set<string>();
    for (const doc of remainingDocs) {
      for (const ref of extractAssetRefs(doc.body)) {
        referencedAssets.add(ref);
      }
    }
    const nextAssets = { ...deletedTree.assets };
    for (const assetName of Object.keys(nextAssets)) {
      if (!referencedAssets.has(assetName)) {
        await storageRef.current.deleteAssetFile(assetName);
        delete nextAssets[assetName];
      }
    }

    const nextTree: VaultTreeState = { ...deletedTree, assets: nextAssets };
    setTree(nextTree);
    await storageRef.current.saveTree(nextTree);
    if (selectedNoteId && affectedSet.has(selectedNoteId)) {
      const remaining = collectSubtreeNotes(nextTree, null);
      setSelectedNoteId(remaining[0]?.id ?? null);
    }
  };

  const handleMoveNode = async (
    id: NodeId,
    newParentId: NodeId | null,
    position?: MoveNodePosition,
  ) => {
    try {
      const nextTree = moveNode(tree, id, newParentId, position);
      if (nextTree === tree) return;
      setTree(nextTree);

      const subtreeIds = new Set(collectSubtreeNotes(nextTree, id).map((n) => n.id));
      const changedNoteMetas: NoteMeta[] = [];
      for (const node of Object.values(nextTree.nodes)) {
        if (node.type !== 'note' || node.deletedAt) continue;
        const prev = tree.nodes[node.id];
        const metaChanged =
          subtreeIds.has(node.id) ||
          !prev ||
          prev.parentId !== node.parentId ||
          prev.order !== node.order;
        if (metaChanged) {
          changedNoteMetas.push(node);
        }
      }

      if (changedNoteMetas.length > 0) {
        setNotesCache((prev) => {
          const updated = { ...prev };
          for (const meta of changedNoteMetas) {
            const existing = updated[meta.id];
            if (existing) {
              updated[meta.id] = { ...existing, meta };
            }
          }
          return updated;
        });
      }

      for (const noteMeta of changedNoteMetas) {
        const doc = notesCache[noteMeta.id];
        if (doc) {
          await storageRef.current.writeNote(nextTree, { ...doc, meta: noteMeta });
        }
      }
      await storageRef.current.saveTree(nextTree);
    } catch (err) {
      showToast(err instanceof Error ? err.message : tApp.invalidMove);
    }
  };

  const handlePasteOrDropImage = useCallback(
    async (file: File): Promise<string | null> => {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const { filename, hash } = await storageRef.current.saveAssetBytes(
        bytes,
        file.type || 'image/png',
      );
      setTree((prev) => {
        const next: VaultTreeState = {
          ...prev,
          updatedAt: nowIso(),
          assets: {
            ...prev.assets,
            [filename]: {
              id: filename,
              hash,
              filename,
              mimeType: file.type || 'image/png',
              size: bytes.byteLength,
              createdAt: nowIso(),
            },
          },
        };
        void storageRef.current.saveTree(next);
        return next;
      });
      const alt = file.name.replace(/\.[^.]+$/, '') || catalog.editor.imageAltDefault;
      return `![${alt}](assets/${filename})`;
    },
    [catalog.editor.imageAltDefault],
  );

  const handleDownloadRemoteImage = useCallback(async (url: string): Promise<string | null> => {
    const MAX_BYTES = 15 * 1024 * 1024;
    let bytes: Uint8Array | null = null;
    let mimeType: string | null = null;

    if (url.startsWith('data:')) {
      const decoded = decodeDataUri(url);
      if (!decoded || decoded.bytes.byteLength === 0 || decoded.bytes.byteLength > MAX_BYTES) {
        return null;
      }
      mimeType = detectImageMimeType(decoded.bytes, decoded.mimeType, url);
      if (!mimeType) return null;
      bytes = decoded.bytes;
    } else if (url.startsWith('http://') || url.startsWith('https://')) {
      if (isTauriRuntime()) {
        const { invoke } = await import('@tauri-apps/api/core');
        const resp = await invoke<{
          status: number;
          headers: Record<string, string>;
          bodyBase64: string;
        }>('native_http_request', {
          req: {
            method: 'GET',
            url,
            headers: { Accept: 'image/*,*/*;q=0.8' },
          },
        });
        if (resp.status < 200 || resp.status >= 300 || !resp.bodyBase64) return null;
        const raw = base64ToBytes(resp.bodyBase64);
        if (raw.byteLength === 0 || raw.byteLength > MAX_BYTES) return null;
        const ct = resp.headers['content-type'] ?? resp.headers['Content-Type'] ?? null;
        mimeType = detectImageMimeType(raw, ct, url);
        if (!mimeType) return null;
        bytes = raw;
      } else {
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const buf = await resp.arrayBuffer();
        if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return null;
        const raw = new Uint8Array(buf);
        mimeType = detectImageMimeType(raw, resp.headers.get('content-type'), url);
        if (!mimeType) return null;
        bytes = raw;
      }
    }

    if (!bytes || !mimeType) return null;

    const { filename, hash } = await storageRef.current.saveAssetBytes(bytes, mimeType);
    const savedAt = nowIso();
    const size = bytes.byteLength;
    const resolvedMime = mimeType;
    setTree((prev) => {
      const next: VaultTreeState = {
        ...prev,
        updatedAt: savedAt,
        assets: {
          ...prev.assets,
          [filename]: {
            id: filename,
            hash,
            filename,
            mimeType: resolvedMime,
            size,
            createdAt: savedAt,
          },
        },
      };
      void storageRef.current.saveTree(next);
      return next;
    });
    return filename;
  }, []);

  const resolveAssetUrl = useCallback(
    (filename: string) => storageRef.current.resolveAssetDataUrl(filename),
    [],
  );

  const pdfLocaleOpts = useMemo(
    () => ({
      lang: locale,
      intlTag,
      tocTitleTemplate: tPdf.tocTitle,
      updatedLabelTemplate: tPdf.updatedLabel,
      sourceLabel: tPdf.sourceLabel,
    }),
    [intlTag, locale, tPdf.sourceLabel, tPdf.tocTitle, tPdf.updatedLabel],
  );

  const handleExportCurrentPdf = async () => {
    if (!activeNote) return;
    await exportNotesToPdf(activeNote.meta.title, [activeNote], resolveAssetUrl, pdfLocaleOpts);
    showToast(tApp.pdfDialogOpened);
  };

  const handleExportFolderPdf = async (folderId: NodeId) => {
    const folder = tree.nodes[folderId];
    if (!folder || folder.type !== 'folder') return;
    const metas = collectSubtreeNotes(tree, folderId);
    const docs = metas.map((m) => notesCache[m.id]).filter((d): d is NoteDocument => Boolean(d));
    if (docs.length === 0) {
      showToast(tApp.pdfFolderEmpty);
      return;
    }
    await exportNotesToPdf(folder.name, docs, resolveAssetUrl, pdfLocaleOpts);
    showToast(fmt(tApp.pdfFolderExported, { name: folder.name, count: docs.length }));
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNote || !tagInput.trim()) return;
    const clean = tagInput.trim().replace(/^#/, '');
    if (activeNote.meta.tags.includes(clean)) {
      setTagInput('');
      return;
    }
    const updatedMeta = {
      ...activeNote.meta,
      tags: [...activeNote.meta.tags, clean],
      updatedAt: nowIso(),
    };
    const updatedDoc: NoteDocument = { ...activeNote, meta: updatedMeta };
    const nextTree: VaultTreeState = {
      ...tree,
      updatedAt: updatedMeta.updatedAt,
      nodes: { ...tree.nodes, [updatedMeta.id]: updatedMeta },
    };
    setTree(nextTree);
    setNotesCache((prev) => ({ ...prev, [updatedMeta.id]: updatedDoc }));
    setTagInput('');
    await storageRef.current.writeNote(nextTree, updatedDoc);
    await storageRef.current.saveTree(nextTree);
  };

  const handleRemoveTag = async (tag: string) => {
    if (!activeNote) return;
    const updatedMeta = {
      ...activeNote.meta,
      tags: activeNote.meta.tags.filter((t) => t !== tag),
      updatedAt: nowIso(),
    };
    const updatedDoc: NoteDocument = { ...activeNote, meta: updatedMeta };
    const nextTree: VaultTreeState = {
      ...tree,
      updatedAt: updatedMeta.updatedAt,
      nodes: { ...tree.nodes, [updatedMeta.id]: updatedMeta },
    };
    setTree(nextTree);
    setNotesCache((prev) => ({ ...prev, [updatedMeta.id]: updatedDoc }));
    await storageRef.current.writeNote(nextTree, updatedDoc);
    await storageRef.current.saveTree(nextTree);
  };

  const handleSyncNow = async () => {
    setSyncBusy(true);
    setCustomSyncStatus(tSettings.statusSyncing);
    try {
      const { report } = await syncRef.current.syncNow(storageRef.current);
      setLastSyncedAt(report.syncedAt);
      await loadVault();
      const conflictNote =
        report.conflicts.length > 0
          ? fmt(tSettings.statusConflictsSuffix, { count: report.conflicts.length })
          : '';
      setCustomSyncStatus(
        fmt(tSettings.statusSyncedFull, {
          downNotes: report.downloadedNotes,
          upNotes: report.uploadedNotes,
          downAssets: report.downloadedAssets,
          upAssets: report.uploadedAssets,
        }) + conflictNote,
      );
      showToast(tSettings.toastSyncComplete);
    } catch (err) {
      const msg = err instanceof Error ? err.message : tSettings.errSync;
      setCustomSyncStatus(msg);
      showToast(msg);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleUpdateDesktopPrefs = async (patch: Partial<DesktopPrefs>) => {
    const next = { ...desktopPrefs, ...patch };
    setDesktopPrefs(next);
    if (!isTauriRuntime()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const saved = await invoke<DesktopPrefs>('desktop_set_prefs', {
        minimizeToTray: next.minimizeToTray,
        autostart: next.autostart,
        startMinimized: next.startMinimized,
      });
      setDesktopPrefs(saved);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update desktop preferences');
    }
  };

  const handlePickVaultDir = async () => {
    if (!isTauriRuntime()) {
      showToast(tApp.vaultDirDesktopOnly);
      return;
    }
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ directory: true, multiple: false, title: tSettings.vaultSection });
    if (typeof selected === 'string') {
      await storageRef.current.setVaultDir(selected);
      await loadVault();
      showToast(fmt(tApp.vaultMoved, { path: selected }));
    }
  };

  const searchMatches = useMemo(() => {
    if (!searchQuery.trim()) return [];
    return searchNotes(Object.values(notesCache), searchQuery);
  }, [notesCache, searchQuery]);

  const noteCount = useMemo(
    () => Object.values(tree.nodes).filter((n) => n.type === 'note' && !n.deletedAt).length,
    [tree],
  );

  return (
    <div className="flex flex-col h-full bg-slate-950 text-slate-100">
      {/* Top Bar */}
      <header className="h-14 px-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            className="p-2 rounded-md hover:bg-slate-800 text-slate-300"
            title={tApp.toggleTree}
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-gradient-to-br from-indigo-500 to-sky-500 flex items-center justify-center text-sm font-bold text-white shadow">
              N
            </div>
            <span className="font-semibold text-base tracking-tight hidden sm:inline">{tApp.name}</span>
            <span className="text-sm text-slate-400 hidden md:inline">
              {fmt(tApp.notesCount, { count: noteCount })}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Edit Mode toggle: Preview only (OFF) vs Split View Markdown + Preview (ON) */}
          <button
            disabled={!activeNote}
            onClick={() => setEditMode((v) => !v)}
            title={tApp.editModeTitle}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-md text-sm font-medium transition-colors disabled:opacity-40 ${
              editMode
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
            }`}
          >
            <Pencil className="w-4 h-4" />
            <span>{tApp.editMode}</span>
          </button>

          <button
            disabled={!activeNote}
            onClick={() => void handleExportCurrentPdf()}
            title={tApp.exportPdfTitle}
            className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-sm text-slate-200"
          >
            <Printer className="w-4 h-4 text-emerald-400" />
            <span className="hidden sm:inline">{tApp.exportPdf}</span>
          </button>

          {isUnlocked && (
            <button
              disabled={syncBusy}
              onClick={() => void handleSyncNow()}
              title={tSettings.syncNow}
              className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm text-white"
            >
              <RefreshCw className={`w-4 h-4 ${syncBusy ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{tSettings.syncNow}</span>
            </button>
          )}

          <button
            onClick={() => setSettingsOpen(true)}
            title={tApp.settingsTitle}
            className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-slate-200"
          >
            <Cloud className={`w-4 h-4 ${isUnlocked ? 'text-emerald-400' : 'text-indigo-400'}`} />
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex min-h-0 relative">
        {sidebarOpen && (
          <div className="absolute md:static inset-y-0 left-0 z-30 h-full shadow-2xl md:shadow-none">
            <TreeSidebar
              tree={tree}
              selectedNoteId={selectedNoteId}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              searchMatches={searchMatches}
              onSelectNote={(id) => {
                setSelectedNoteId(id);
                if (window.innerWidth < 768) setSidebarOpen(false);
              }}
              onCreateFolder={(pid) => void handleCreateFolder(pid)}
              onCreateNote={(pid) => void handleCreateNote(pid)}
              onRenameNode={(id, name) => void handleRenameNode(id, name)}
              onDeleteNode={(id) => void handleDeleteNode(id)}
              onMoveNode={(id, pid, pos) => void handleMoveNode(id, pid, pos)}
              onExportFolderPdf={(fid) => void handleExportFolderPdf(fid)}
            />
          </div>
        )}

        <main className="flex-1 flex flex-col min-w-0">
          {activeNote ? (
            <>
              {/* Note Metadata Header */}
              <div className="px-5 py-3 bg-slate-900/60 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
                <input
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={commitActiveTitleRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      setTitleDraft(activeNote.meta.title);
                      e.currentTarget.blur();
                    }
                  }}
                  className="bg-transparent text-xl font-bold text-white outline-none flex-1 min-w-[200px]"
                  placeholder={tApp.titlePlaceholder}
                />
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {activeNote.meta.sourceUrl && (
                    <a
                      href={activeNote.meta.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                    >
                      <ExternalLink className="w-3.5 h-3.5" /> {tApp.sourceLink}
                    </a>
                  )}
                  {activeNote.meta.tags.map((tag) => (
                    <button
                      key={tag}
                      title={tApp.removeTagTitle}
                      onClick={() => void handleRemoveTag(tag)}
                      className="px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 hover:bg-red-500/25 hover:text-red-200"
                    >
                      #{tag}
                    </button>
                  ))}
                  <form onSubmit={handleAddTag} className="inline-flex items-center">
                    <Tag className="w-3.5 h-3.5 text-slate-500 mr-1" />
                    <input
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      placeholder={tApp.addTagPlaceholder}
                      className="w-20 focus:w-28 transition-all bg-slate-950 border border-slate-800 rounded px-2 py-1 text-sm text-slate-300 outline-none"
                    />
                  </form>
                </div>
              </div>

              {/* Content Area: Preview only by default; Split View (Editor + Preview) when Edit Mode is active */}
              <div className="flex-1 flex flex-col md:flex-row min-h-0">
                {editMode && (
                  <div className="w-full md:w-1/2 h-1/2 md:h-full border-b md:border-b-0 md:border-r border-slate-800 min-w-0 min-h-0">
                    <MarkdownEditor
                      value={activeNote.body}
                      onChange={handleBodyChange}
                      onPasteOrDropImage={handlePasteOrDropImage}
                      onDownloadRemoteImage={handleDownloadRemoteImage}
                    />
                  </div>
                )}
                <div className={`${editMode ? 'w-full md:w-1/2 h-1/2 md:h-full' : 'w-full h-full'} min-w-0 min-h-0`}>
                  <MarkdownPreview markdown={activeNote.body} resolveAssetUrl={resolveAssetUrl} />
                </div>
              </div>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 gap-4 p-6">
              <p className="text-base">{tApp.emptyState}</p>
              <button
                onClick={() => void handleCreateNote(null)}
                className="px-5 py-2.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white"
              >
                {tApp.createFirstNote}
              </button>
            </div>
          )}
        </main>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        bridgeInfo={bridgeInfo}
        onPickVaultDir={handlePickVaultDir}
        desktopPrefs={desktopPrefs}
        onUpdateDesktopPrefs={handleUpdateDesktopPrefs}
        sync={{
          hasBuiltInAppKey: syncRef.current.hasBuiltInAppKey(),
          customAppKey,
          effectiveAppKey: syncRef.current.getAppKey(),
          onCustomAppKeyChange: (val) => {
            syncRef.current.setCustomAppKey(val);
            setCustomAppKey(val);
          },
          isAuthorized,
          isAwaitingCode,
          pendingAuthUrl,
          isUnlocked,
          syncStatus,
          lastSyncedAt,
          syncBusy,
          onBeginDropboxAuth: async () => {
            try {
              const authUrl = await syncRef.current.beginAuthorization();
              setPendingAuthUrl(authUrl);
              setIsAwaitingCode(true);
              setCustomSyncStatus(tSettings.statusAwaitingCode);
            } catch (err) {
              const msg = err instanceof Error ? err.message : tSettings.dropboxAuthError;
              setCustomSyncStatus(msg);
              showToast(msg);
            }
          },
          onCompleteDropboxAuth: async (code) => {
            setSyncBusy(true);
            try {
              await syncRef.current.completeAuthorization(code);
              setIsAuthorized(true);
              setIsAwaitingCode(false);
              setPendingAuthUrl(null);
              setCustomSyncStatus(tSettings.statusConnectedLocked);
              showToast(tSettings.dropboxAuthorizedMsg);
            } finally {
              setSyncBusy(false);
            }
          },
          onExportPairingToken: () => syncRef.current.exportPairingToken(),
          onExportPairingQrUri: () => syncRef.current.exportPairingQrUri(),
          onImportPairingToken: async (token) => {
            setSyncBusy(true);
            try {
              await syncRef.current.importPairingToken(token);
              setCustomAppKey(syncRef.current.getCustomAppKey());
              setIsAuthorized(true);
              setIsAwaitingCode(false);
              setPendingAuthUrl(null);
              setCustomSyncStatus(tSettings.statusConnectedLocked);
              showToast(tSettings.dropboxAuthorizedMsg);
            } finally {
              setSyncBusy(false);
            }
          },
          onDisconnect: () => {
            syncRef.current.disconnect();
            setIsAuthorized(false);
            setIsAwaitingCode(false);
            setPendingAuthUrl(null);
            setIsUnlocked(false);
            setLastSyncedAt(null);
            setCustomSyncStatus(tSettings.statusDisconnected);
          },
          onUnlockOrCreateVault: async (password) => {
            setSyncBusy(true);
            try {
              const { created } = await syncRef.current.unlockOrCreateVault(password);
              setIsUnlocked(true);
              setCustomSyncStatus(created ? tSettings.statusVaultCreated : tSettings.statusVaultUnlocked);
              const { report } = await syncRef.current.syncNow(storageRef.current);
              setLastSyncedAt(report.syncedAt);
              await loadVault();
              setCustomSyncStatus(
                fmt(tSettings.statusSyncedNotes, {
                  down: report.downloadedNotes,
                  up: report.uploadedNotes,
                }),
              );
              showToast(tSettings.toastSyncComplete);
            } finally {
              setSyncBusy(false);
            }
          },
          onChangePassword: async (currentPass, newPass) => {
            setSyncBusy(true);
            try {
              await syncRef.current.changePassword(currentPass, newPass);
              showToast(tSettings.toastPassUpdated);
            } finally {
              setSyncBusy(false);
            }
          },
          onSyncNow: handleSyncNow,
        }}
      />

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 bg-slate-800 border border-indigo-500/40 text-slate-100 text-sm px-4 py-3 rounded-lg shadow-xl flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 text-indigo-400" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
export default App;
