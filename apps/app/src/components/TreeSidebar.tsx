import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Printer,
  Search,
  Trash2,
} from 'lucide-react';
import { getChildren, type NodeId, type TreeNode, type VaultTreeState } from '@notecatcher/core';
import { useI18n } from '../lib/i18n.tsx';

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
  onMoveNode: (id: NodeId, newParentId: NodeId | null) => void;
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
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const isExpanded = (id: NodeId) => expanded[id] !== false;
  const toggleFolder = (id: NodeId) =>
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] !== false) }));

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

  const renderNode = (node: TreeNode, depth: number) => {
    const isFolder = node.type === 'folder';
    const open = isFolder && isExpanded(node.id);
    const isSelected = !isFolder && node.id === selectedNoteId;
    const isDragTarget = dragOverId === node.id;

    return (
      <div key={node.id}>
        <div
          draggable={editingId !== node.id}
          onDragStart={(e) => {
            e.dataTransfer.setData('text/notecatcher-node', node.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            if (isFolder) {
              e.preventDefault();
              setDragOverId(node.id);
            }
          }}
          onDragLeave={() => {
            if (dragOverId === node.id) setDragOverId(null);
          }}
          onDrop={(e) => {
            if (!isFolder) return;
            e.preventDefault();
            setDragOverId(null);
            const draggedId = e.dataTransfer.getData('text/notecatcher-node');
            if (draggedId && draggedId !== node.id) {
              onMoveNode(draggedId, node.id);
            }
          }}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className={`group flex items-center gap-1.5 rounded-md pr-1.5 py-1 text-sm cursor-pointer select-none transition-colors ${
            isDragTarget
              ? 'bg-indigo-500/30 ring-1 ring-indigo-400'
              : isSelected
                ? 'bg-indigo-600/25 text-indigo-200 font-medium'
                : 'text-slate-300 hover:bg-slate-800/80 hover:text-slate-100'
          }`}
          onClick={() => {
            if (isFolder) toggleFolder(node.id);
            else onSelectNote(node.id);
          }}
        >
          {isFolder ? (
            <span className="text-slate-500">
              {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </span>
          ) : (
            <span className="w-3.5" />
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
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setEditingId(null);
              }}
              onClick={(e) => e.stopPropagation()}
              className="flex-1 min-w-0 bg-slate-900 border border-indigo-500 rounded px-1.5 py-0.5 text-xs text-white outline-none"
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

        {isFolder && open && (
          <div>
            {getChildren(tree, node.id).map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="flex flex-col h-full bg-slate-900/95 border-r border-slate-800 w-72 shrink-0">
      <div className="p-3 border-b border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            {t.treeHeader}
          </span>
          <div className="flex items-center gap-1">
            <button
              title={t.newRootNote}
              onClick={() => onCreateNote(null)}
              className="p-1.5 rounded-md bg-indigo-600/20 hover:bg-indigo-600/40 text-indigo-300 transition-colors"
            >
              <FilePlus2 className="w-4 h-4" />
            </button>
            <button
              title={t.newRootFolder}
              onClick={() => onCreateFolder(null)}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded-md pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 outline-none"
          />
        </div>
      </div>

      <div
        className="flex-1 overflow-y-auto p-2 space-y-0.5"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverId('__root__');
        }}
        onDragLeave={() => {
          if (dragOverId === '__root__') setDragOverId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOverId(null);
          const draggedId = e.dataTransfer.getData('text/notecatcher-node');
          if (draggedId) onMoveNode(draggedId, null);
        }}
      >
        {searchQuery.trim() ? (
          searchMatches.length === 0 ? (
            <p className="text-xs text-slate-500 px-2 py-4 text-center">{t.noResults}</p>
          ) : (
            searchMatches.map((res) => (
              <button
                key={res.noteId}
                onClick={() => onSelectNote(res.noteId)}
                className={`w-full text-left p-2 rounded-md transition-colors ${
                  res.noteId === selectedNoteId
                    ? 'bg-indigo-600/25 text-indigo-100'
                    : 'hover:bg-slate-800 text-slate-300'
                }`}
              >
                <div className="text-xs font-medium truncate">{res.title}</div>
                {res.snippet && (
                  <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">{res.snippet}</div>
                )}
              </button>
            ))
          )
        ) : (
          getChildren(tree, null).map((node) => renderNode(node, 0))
        )}
      </div>
    </aside>
  );
};
