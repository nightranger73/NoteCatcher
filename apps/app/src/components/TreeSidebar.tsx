import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Pencil,
  Printer,
  Search,
  Trash2,
} from 'lucide-react';
import {
  getChildren,
  isDescendantOf,
  type MoveNodePosition,
  type NodeId,
  type TreeNode,
  type VaultTreeState,
} from '@notecatcher/core';
import { useI18n } from '../lib/i18n.tsx';

type DropTarget =
  | { kind: 'node'; targetId: NodeId; mode: 'before' | 'inside' | 'after' }
  | { kind: 'root' }
  | null;

interface PendingDrag {
  nodeId: NodeId;
  startX: number;
  startY: number;
  isTouchGrip: boolean;
}

interface TreeSidebarProps {
  tree: VaultTreeState;
  selectedNoteId: NodeId | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchMatches: { noteId: string; title: string; snippet: string }[];
  onSelectNote: (noteId: NodeId) => void;
  onCreateFolder: (parentId: NodeId | null) => void;
  onCreateNote: (parentId: NodeId | null) => void;
  onRenameNode: (id: NodeId, newName: string) => void;
  onDeleteNode: (id: NodeId) => void;
  onMoveNode: (id: NodeId, newParentId: NodeId | null, position?: MoveNodePosition) => void;
  onExportFolderPdf: (folderId: NodeId) => void;
}

export const TreeSidebar: React.FC<TreeSidebarProps> = ({
  tree,
  selectedNoteId,
  searchQuery,
  onSearchChange,
  searchMatches,
  onSelectNote,
  onCreateFolder,
  onCreateNote,
  onRenameNode,
  onDeleteNode,
  onMoveNode,
  onExportFolderPdf,
}) => {
  const { catalog } = useI18n();
  const t = catalog.sidebar;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<NodeId | null>(null);
  const [editingValue, setEditingValue] = useState('');

  // Pointer-based drag & drop state (reliable across WebKitGTK/Wayland, WebView2, Android, and browsers)
  const [draggingId, setDraggingId] = useState<NodeId | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget>(null);

  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const rootDropRef = useRef<HTMLDivElement | null>(null);
  const pendingDragRef = useRef<PendingDrag | null>(null);
  const draggingIdRef = useRef<NodeId | null>(null);
  const dropTargetRef = useRef<DropTarget>(null);
  const suppressClickRef = useRef(false);
  const expandTimerRef = useRef<{ folderId: NodeId; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const onMoveNodeRef = useRef(onMoveNode);
  onMoveNodeRef.current = onMoveNode;

  const isExpanded = useCallback((id: NodeId) => expanded[id] !== false, [expanded]);
  const toggleFolder = (id: NodeId) =>
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] !== false) }));

  const clearAutoExpandTimer = useCallback(() => {
    if (expandTimerRef.current) {
      clearTimeout(expandTimerRef.current.timer);
      expandTimerRef.current = null;
    }
  }, []);

  const resetDrag = useCallback(() => {
    clearAutoExpandTimer();
    pendingDragRef.current = null;
    draggingIdRef.current = null;
    dropTargetRef.current = null;
    setDraggingId(null);
    setDragPos(null);
    setDropTarget(null);
    document.body.style.userSelect = '';
  }, [clearAutoExpandTimer]);

  const computeDropTarget = useCallback(
    (clientX: number, clientY: number, activeDragId: NodeId): DropTarget => {
      const currentTree = treeRef.current;
      const draggedNode = currentTree.nodes[activeDragId];
      if (!draggedNode) return null;

      // Dedicated root drop zone at the bottom of the tree
      const rootEl = rootDropRef.current;
      if (rootEl) {
        const rr = rootEl.getBoundingClientRect();
        if (clientX >= rr.left && clientX <= rr.right && clientY >= rr.top && clientY <= rr.bottom) {
          return { kind: 'root' };
        }
      }

      const container = treeContainerRef.current;
      if (!container) return null;
      const cr = container.getBoundingClientRect();
      if (clientX < cr.left || clientX > cr.right || clientY < cr.top || clientY > cr.bottom) {
        return null;
      }

      // Auto-scroll when pointer is near top or bottom edge of the tree container
      const edgeThreshold = 36;
      if (clientY < cr.top + edgeThreshold) {
        container.scrollTop -= 8;
      } else if (clientY > cr.bottom - edgeThreshold) {
        container.scrollTop += 8;
      }

      const rows = container.querySelectorAll<HTMLElement>('[data-tree-node-id]');
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (clientY < rect.top || clientY > rect.bottom) continue;

        const targetId = row.dataset.treeNodeId;
        if (!targetId) continue;
        const targetNode = currentTree.nodes[targetId];
        if (!targetNode || targetNode.deletedAt) continue;

        // Disallow dropping onto self or dropping a folder into any of its descendants
        if (targetId === activeDragId) return null;
        if (draggedNode.type === 'folder' && isDescendantOf(currentTree, targetId, activeDragId)) {
          return null;
        }

        const ratio = (clientY - rect.top) / Math.max(1, rect.height);

        if (draggedNode.type === 'note') {
          if (targetNode.type === 'folder') {
            // Notes always live inside folders (or after sibling folders), so the whole folder row is an easy drop target
            return { kind: 'node', targetId, mode: 'inside' };
          }
          return { kind: 'node', targetId, mode: ratio < 0.5 ? 'before' : 'after' };
        }

        // Dragging a folder
        if (targetNode.type === 'folder') {
          const mode: 'before' | 'inside' | 'after' =
            ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside';
          return { kind: 'node', targetId, mode };
        }

        // Dragging a folder over a note targets the note's parent folder (or root)
        if (targetNode.parentId === null) {
          return { kind: 'root' };
        }
        if (isDescendantOf(currentTree, targetNode.parentId, activeDragId)) {
          return null;
        }
        return { kind: 'node', targetId: targetNode.parentId, mode: 'inside' };
      }

      // Pointer is in empty space inside the tree container -> move to root
      return { kind: 'root' };
    },
    [],
  );

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const pending = pendingDragRef.current;
      let activeId = draggingIdRef.current;

      if (!activeId && pending) {
        const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
        const threshold = pending.isTouchGrip ? 2 : 5;
        if (dist < threshold) return;
        activeId = pending.nodeId;
        draggingIdRef.current = activeId;
        setDraggingId(activeId);
        document.body.style.userSelect = 'none';
      }

      if (!activeId) return;

      setDragPos({ x: e.clientX, y: e.clientY });
      const nextTarget = computeDropTarget(e.clientX, e.clientY, activeId);
      dropTargetRef.current = nextTarget;
      setDropTarget(nextTarget);

      // Auto-expand collapsed folder after hovering over it for 450ms
      if (
        nextTarget?.kind === 'node' &&
        nextTarget.mode === 'inside' &&
        treeRef.current.nodes[nextTarget.targetId]?.type === 'folder' &&
        expandedRef.current[nextTarget.targetId] === false
      ) {
        if (expandTimerRef.current?.folderId !== nextTarget.targetId) {
          clearAutoExpandTimer();
          const folderId = nextTarget.targetId;
          expandTimerRef.current = {
            folderId,
            timer: setTimeout(() => {
              setExpanded((prev) => ({ ...prev, [folderId]: true }));
              expandTimerRef.current = null;
            }, 450),
          };
        }
      } else {
        clearAutoExpandTimer();
      }
    };

    const handlePointerUp = () => {
      const activeId = draggingIdRef.current;
      const target = dropTargetRef.current;

      if (activeId) {
        suppressClickRef.current = true;
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);

        if (target?.kind === 'root') {
          onMoveNodeRef.current(activeId, null);
        } else if (target?.kind === 'node') {
          const targetNode = treeRef.current.nodes[target.targetId];
          if (targetNode) {
            if (target.mode === 'inside') {
              setExpanded((prev) => ({ ...prev, [target.targetId]: true }));
              onMoveNodeRef.current(activeId, target.targetId);
            } else if (target.mode === 'before') {
              onMoveNodeRef.current(activeId, targetNode.parentId, { beforeId: targetNode.id });
            } else if (target.mode === 'after') {
              onMoveNodeRef.current(activeId, targetNode.parentId, { afterId: targetNode.id });
            }
          }
        }
      }

      resetDrag();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (draggingIdRef.current || pendingDragRef.current)) {
        resetDrag();
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', resetDrag);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', resetDrag);
      window.removeEventListener('keydown', handleKeyDown);
      clearAutoExpandTimer();
      document.body.style.userSelect = '';
    };
  }, [clearAutoExpandTimer, computeDropTarget, resetDrag]);

  const startPendingDrag = (
    e: React.PointerEvent,
    nodeId: NodeId,
    isTouchGrip: boolean,
  ) => {
    if (editingId !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // On touchscreens, only start drag from the explicit drag grip so normal scrolling works smoothly
    if (e.pointerType === 'touch' && !isTouchGrip) return;
    if (isTouchGrip) {
      e.preventDefault();
      e.stopPropagation();
    }
    pendingDragRef.current = {
      nodeId,
      startX: e.clientX,
      startY: e.clientY,
      isTouchGrip,
    };
  };

  const startRename = (node: TreeNode) => {
    setEditingId(node.id);
    setEditingValue(node.type === 'folder' ? node.name : node.title);
  };

  const commitRename = () => {
    if (editingId && editingValue.trim()) {
      onRenameNode(editingId, editingValue.trim());
    }
    setEditingId(null);
  };

  const draggedNode = draggingId ? tree.nodes[draggingId] : null;

  const renderNode = (node: TreeNode, depth: number) => {
    const isFolder = node.type === 'folder';
    const open = isFolder && isExpanded(node.id);
    const isSelected = !isFolder && node.id === selectedNoteId;
    const isBeingDragged = draggingId === node.id;
    const isDropInside =
      dropTarget?.kind === 'node' && dropTarget.targetId === node.id && dropTarget.mode === 'inside';
    const isDropBefore =
      dropTarget?.kind === 'node' && dropTarget.targetId === node.id && dropTarget.mode === 'before';
    const isDropAfter =
      dropTarget?.kind === 'node' && dropTarget.targetId === node.id && dropTarget.mode === 'after';
    const lineLeftPx = depth * 16 + 10;

    return (
      <div key={node.id}>
        <div className="relative">
          {isDropBefore && (
            <div
              style={{ left: `${lineLeftPx}px` }}
              className="pointer-events-none absolute -top-[1px] right-2 h-0.5 bg-indigo-400 rounded-full z-20"
            >
              <span className="absolute -left-1 -top-[3px] w-2 h-2 rounded-full bg-indigo-400" />
            </div>
          )}

          <div
            data-tree-node-id={node.id}
            onPointerDown={(e) => {
              const targetEl = e.target as HTMLElement | null;
              if (targetEl?.closest('button, input')) return;
              startPendingDrag(e, node.id, false);
            }}
            style={{ paddingLeft: `${depth * 16 + 6}px` }}
            className={`group flex items-center gap-1.5 rounded-md pr-2 py-1.5 text-[15px] cursor-pointer select-none transition-colors ${
              isBeingDragged
                ? 'opacity-40 bg-slate-800/40'
                : isDropInside
                  ? 'bg-indigo-500/30 ring-2 ring-indigo-400 text-white'
                  : isSelected
                    ? 'bg-indigo-600/25 text-indigo-200 font-medium'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-slate-100'
            }`}
            onClick={() => {
              if (suppressClickRef.current) return;
              if (isFolder) toggleFolder(node.id);
              else onSelectNote(node.id);
            }}
          >
            <span
              title={t.dragToMove}
              onPointerDown={(e) => startPendingDrag(e, node.id, true)}
              className="touch-none cursor-grab active:cursor-grabbing text-slate-600 hover:text-slate-300 md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0"
            >
              <GripVertical className="w-3.5 h-3.5" />
            </span>

            {isFolder ? (
              <span className="text-slate-500 shrink-0">
                {open ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </span>
            ) : (
              <span className="w-3.5 shrink-0" />
            )}

            {isFolder ? (
              open ? (
                <FolderOpen className="w-4 h-4 shrink-0 text-amber-400" />
              ) : (
                <Folder className="w-4 h-4 shrink-0 text-amber-400/80" />
              )
            ) : (
              <FileText className="w-4 h-4 shrink-0 text-indigo-400" />
            )}

            {editingId === node.id ? (
              <input
                autoFocus
                value={editingValue}
                onChange={(e) => setEditingValue(e.target.value)}
                onBlur={commitRename}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setEditingId(null);
                }}
                onClick={(e) => e.stopPropagation()}
                className="flex-1 min-w-0 bg-slate-900 border border-indigo-500 rounded px-2 py-0.5 text-sm text-white outline-none"
              />
            ) : (
              <span className="flex-1 truncate">{isFolder ? node.name : node.title}</span>
            )}

            <div
              className="hidden group-hover:flex items-center gap-0.5 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {isFolder && (
                <>
                  <button
                    title={t.newNoteInFolder}
                    onClick={() => onCreateNote(node.id)}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                  >
                    <FilePlus2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title={t.newSubfolder}
                    onClick={() => onCreateFolder(node.id)}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title={t.exportBranchPdf}
                    onClick={() => onExportFolderPdf(node.id)}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                  >
                    <Printer className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                title={t.rename}
                onClick={() => startRename(node)}
                className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
              >
                <Pencil className="w-3 h-3" />
              </button>
              <button
                title={t.delete}
                onClick={() => onDeleteNode(node.id)}
                className="p-1 rounded hover:bg-red-900/60 text-slate-400 hover:text-red-300"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>

          {isDropAfter && (
            <div
              style={{ left: `${lineLeftPx}px` }}
              className="pointer-events-none absolute -bottom-[1px] right-2 h-0.5 bg-indigo-400 rounded-full z-20"
            >
              <span className="absolute -left-1 -top-[3px] w-2 h-2 rounded-full bg-indigo-400" />
            </div>
          )}
        </div>

        {isFolder && open && (
          <div>
            {getChildren(tree, node.id).map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="flex flex-col h-full bg-slate-900/95 border-r border-slate-800 w-80 shrink-0">
      <div className="p-3.5 border-b border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold uppercase tracking-wider text-slate-300">
            {t.treeHeader}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              title={t.newRootNote}
              onClick={() => onCreateNote(null)}
              className="p-2 rounded-md bg-indigo-600/20 hover:bg-indigo-600/40 text-indigo-300 transition-colors"
            >
              <FilePlus2 className="w-4 h-4" />
            </button>
            <button
              title={t.newRootFolder}
              onClick={() => onCreateFolder(null)}
              className="p-2 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded-md pl-9 pr-3 py-2 text-sm text-slate-200 placeholder-slate-500 outline-none"
          />
        </div>
      </div>

      <div
        ref={treeContainerRef}
        className={`flex-1 overflow-y-auto p-2 space-y-0.5 transition-colors ${
          draggingId && dropTarget?.kind === 'root' ? 'bg-indigo-500/5' : ''
        }`}
      >
        {searchQuery.trim() ? (
          searchMatches.length === 0 ? (
            <p className="text-sm text-slate-500 px-3 py-5 text-center">{t.noResults}</p>
          ) : (
            searchMatches.map((res) => (
              <button
                key={res.noteId}
                onClick={() => onSelectNote(res.noteId)}
                className={`w-full text-left p-2.5 rounded-md transition-colors ${
                  res.noteId === selectedNoteId
                    ? 'bg-indigo-600/25 text-indigo-100'
                    : 'hover:bg-slate-800 text-slate-300'
                }`}
              >
                <div className="text-sm font-medium truncate">{res.title}</div>
                {res.snippet && (
                  <div className="text-xs text-slate-400 line-clamp-2 mt-0.5">{res.snippet}</div>
                )}
              </button>
            ))
          )
        ) : (
          <>
            {getChildren(tree, null).map((node) => renderNode(node, 0))}
            {draggingId && (
              <div
                ref={rootDropRef}
                className={`mt-3 px-3 py-2.5 rounded-md border border-dashed text-xs text-center transition-colors ${
                  dropTarget?.kind === 'root'
                    ? 'border-indigo-400 bg-indigo-500/20 text-indigo-100 font-medium'
                    : 'border-slate-700 text-slate-400'
                }`}
              >
                {t.dropToRoot}
              </div>
            )}
          </>
        )}
      </div>

      {draggedNode && dragPos && (
        <div
          style={{ left: dragPos.x + 14, top: dragPos.y + 12 }}
          className="fixed pointer-events-none z-50 flex items-center gap-2 max-w-[240px] px-3 py-1.5 rounded-md bg-slate-800/95 border border-indigo-400/70 text-slate-100 text-sm shadow-2xl"
        >
          {draggedNode.type === 'folder' ? (
            <Folder className="w-4 h-4 shrink-0 text-amber-400" />
          ) : (
            <FileText className="w-4 h-4 shrink-0 text-indigo-400" />
          )}
          <span className="truncate">
            {draggedNode.type === 'folder' ? draggedNode.name : draggedNode.title}
          </span>
        </div>
      )}
    </aside>
  );
};
