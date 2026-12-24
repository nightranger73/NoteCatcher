import type { FolderNode, NodeId, NoteMeta, TreeNode, VaultTreeState } from './types.ts';
import { generateId, nowIso, sanitizePathSegment } from './markdown.ts';

export function createEmptyTree(): VaultTreeState {
  return {
    schemaVersion: 1,
    updatedAt: nowIso(),
    nodes: {},
    assets: {},
  };
}

export function getChildren(
  tree: VaultTreeState,
  parentId: NodeId | null,
  options?: { includeDeleted?: boolean },
): TreeNode[] {
  const includeDeleted = options?.includeDeleted ?? false;
  return Object.values(tree.nodes)
    .filter((node) => node.parentId === parentId && (includeDeleted || !node.deletedAt))
    .sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === 'folder' ? -1 : 1;
      }
      if (a.order !== b.order) {
        return a.order - b.order;
      }
      const nameA = a.type === 'folder' ? a.name : a.title;
      const nameB = b.type === 'folder' ? b.name : b.title;
      return nameA.localeCompare(nameB);
    });
}

function nextOrderForParent(tree: VaultTreeState, parentId: NodeId | null): number {
  const siblings = getChildren(tree, parentId);
  if (siblings.length === 0) return 0;
  return Math.max(...siblings.map((s) => s.order)) + 1;
}

export function createFolder(
  tree: VaultTreeState,
  input: { name: string; parentId?: NodeId | null; id?: NodeId },
): { tree: VaultTreeState; folder: FolderNode } {
  const parentId = input.parentId ?? null;
  if (parentId !== null) {
    const parent = tree.nodes[parentId];
    if (!parent || parent.type !== 'folder' || parent.deletedAt) {
      throw new Error(`Parent folder not found: ${parentId}`);
    }
  }
  const now = nowIso();
  const folder: FolderNode = {
    id: input.id ?? generateId(),
    type: 'folder',
    name: input.name.trim() || 'New Folder',
    parentId,
    order: nextOrderForParent(tree, parentId),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  return {
    tree: {
      ...tree,
      updatedAt: now,
      nodes: { ...tree.nodes, [folder.id]: folder },
    },
    folder,
  };
}

export function createNoteMeta(
  tree: VaultTreeState,
  input: {
    title: string;
    parentId?: NodeId | null;
    id?: NodeId;
    tags?: string[];
    sourceUrl?: string;
    contentHash?: string;
  },
): { tree: VaultTreeState; note: NoteMeta } {
  const parentId = input.parentId ?? null;
  if (parentId !== null) {
    const parent = tree.nodes[parentId];
    if (!parent || parent.type !== 'folder' || parent.deletedAt) {
      throw new Error(`Parent folder not found: ${parentId}`);
    }
  }
  const now = nowIso();
  const note: NoteMeta = {
    id: input.id ?? generateId(),
    type: 'note',
    title: input.title.trim() || 'Untitled Note',
    parentId,
    order: nextOrderForParent(tree, parentId),
    tags: input.tags ?? [],
    sourceUrl: input.sourceUrl,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    contentHash: input.contentHash ?? '',
  };
  return {
    tree: {
      ...tree,
      updatedAt: now,
      nodes: { ...tree.nodes, [note.id]: note },
    },
    note,
  };
}

export function renameNode(tree: VaultTreeState, id: NodeId, newName: string): VaultTreeState {
  const node = tree.nodes[id];
  if (!node) {
    throw new Error(`Node not found: ${id}`);
  }
  const trimmed = newName.trim();
  if (!trimmed) {
    throw new Error('Name cannot be empty');
  }
  const now = nowIso();
  const updated: TreeNode =
    node.type === 'folder'
      ? { ...node, name: trimmed, updatedAt: now }
      : { ...node, title: trimmed, updatedAt: now };

  return {
    ...tree,
    updatedAt: now,
    nodes: { ...tree.nodes, [id]: updated },
  };
}

export function isDescendantOf(
  tree: VaultTreeState,
  candidateId: NodeId,
  ancestorId: NodeId,
): boolean {
  let current: NodeId | null = candidateId;
  const visited = new Set<NodeId>();
  while (current !== null) {
    if (current === ancestorId) return true;
    if (visited.has(current)) break;
    visited.add(current);
    current = tree.nodes[current]?.parentId ?? null;
  }
  return false;
}

export interface MoveNodePosition {
  /** Place the moved node immediately before this sibling ID inside `newParentId`. */
  beforeId?: NodeId;
  /** Place the moved node immediately after this sibling ID inside `newParentId`. */
  afterId?: NodeId;
}

export function moveNode(
  tree: VaultTreeState,
  id: NodeId,
  newParentId: NodeId | null,
  newOrderOrPosition?: number | MoveNodePosition,
): VaultTreeState {
  const node = tree.nodes[id];
  if (!node) {
    throw new Error(`Node not found: ${id}`);
  }
  if (newParentId !== null) {
    const targetParent = tree.nodes[newParentId];
    if (!targetParent || targetParent.type !== 'folder' || targetParent.deletedAt) {
      throw new Error(`Target parent folder not found: ${newParentId}`);
    }
    if (node.type === 'folder' && isDescendantOf(tree, newParentId, id)) {
      throw new Error('Cannot move a folder into itself or one of its descendants');
    }
  }

  const now = nowIso();

  // Explicit numeric order (legacy / direct API)
  if (typeof newOrderOrPosition === 'number') {
    return {
      ...tree,
      updatedAt: now,
      nodes: {
        ...tree.nodes,
        [id]: {
          ...node,
          parentId: newParentId,
          order: newOrderOrPosition,
          updatedAt: now,
        },
      },
    };
  }

  const position = newOrderOrPosition;
  const currentSameType = getChildren(tree, newParentId).filter((s) => s.type === node.type);
  const siblingsWithoutMoved = currentSameType.filter((s) => s.id !== id);

  let insertIdx = siblingsWithoutMoved.length;
  if (position?.beforeId) {
    const targetIdx = siblingsWithoutMoved.findIndex((s) => s.id === position.beforeId);
    if (targetIdx !== -1) {
      insertIdx = targetIdx;
    } else {
      const ref = tree.nodes[position.beforeId];
      if (ref && ref.type !== node.type) {
        insertIdx = node.type === 'note' ? 0 : siblingsWithoutMoved.length;
      }
    }
  } else if (position?.afterId) {
    const targetIdx = siblingsWithoutMoved.findIndex((s) => s.id === position.afterId);
    if (targetIdx !== -1) {
      insertIdx = targetIdx + 1;
    } else {
      const ref = tree.nodes[position.afterId];
      if (ref && ref.type !== node.type) {
        insertIdx = node.type === 'note' ? 0 : siblingsWithoutMoved.length;
      }
    }
  }

  // No-op check: same parent and already at the exact target index
  if (node.parentId === newParentId) {
    const prevIdx = currentSameType.findIndex((s) => s.id === id);
    if (prevIdx === insertIdx) {
      return tree;
    }
  }

  const ordered = [
    ...siblingsWithoutMoved.slice(0, insertIdx),
    node,
    ...siblingsWithoutMoved.slice(insertIdx),
  ];

  const nextNodes: Record<NodeId, TreeNode> = { ...tree.nodes };
  ordered.forEach((item, index) => {
    const isMoved = item.id === id;
    if (isMoved || item.order !== index) {
      nextNodes[item.id] = {
        ...item,
        parentId: isMoved ? newParentId : item.parentId,
        order: index,
        updatedAt: now,
      };
    }
  });

  return {
    ...tree,
    updatedAt: now,
    nodes: nextNodes,
  };
}

export function deleteNode(
  tree: VaultTreeState,
  id: NodeId,
  options?: { soft?: boolean },
): { tree: VaultTreeState; affectedIds: NodeId[] } {
  const root = tree.nodes[id];
  if (!root) {
    return { tree, affectedIds: [] };
  }
  const soft = options?.soft ?? true;
  const affectedIds: NodeId[] = [];

  const collect = (nodeId: NodeId) => {
    affectedIds.push(nodeId);
    for (const child of Object.values(tree.nodes)) {
      if (child.parentId === nodeId) {
        collect(child.id);
      }
    }
  };
  collect(id);

  const now = nowIso();
  const nextNodes: Record<NodeId, TreeNode> = { ...tree.nodes };
  for (const targetId of affectedIds) {
    if (soft) {
      const target = nextNodes[targetId];
      if (target) {
        nextNodes[targetId] = { ...target, deletedAt: now, updatedAt: now };
      }
    } else {
      delete nextNodes[targetId];
    }
  }

  return {
    tree: { ...tree, updatedAt: now, nodes: nextNodes },
    affectedIds,
  };
}

export function getNodePath(tree: VaultTreeState, id: NodeId): TreeNode[] {
  const path: TreeNode[] = [];
  let current: NodeId | null = id;
  const visited = new Set<NodeId>();
  while (current !== null) {
    if (visited.has(current)) break;
    visited.add(current);
    const node: TreeNode | undefined = tree.nodes[current];
    if (!node) break;
    path.unshift(node);
    current = node.parentId;
  }
  return path;
}

/**
 * Computes a deterministic, collision-resistant relative path for a node in the local vault.
 */
export function getRelativeFsPath(tree: VaultTreeState, id: NodeId): string {
  const chain = getNodePath(tree, id);
  if (chain.length === 0) {
    throw new Error(`Node not found: ${id}`);
  }

  const segments = chain.map((node) => {
    const rawName = node.type === 'folder' ? node.name : node.title;
    const base = sanitizePathSegment(rawName);
    const siblings = getChildren(tree, node.parentId);
    const sameNameSiblings = siblings.filter((s) => {
      if (s.type !== node.type) return false;
      const sName = s.type === 'folder' ? s.name : s.title;
      return sanitizePathSegment(sName).toLowerCase() === base.toLowerCase();
    });

    const disambiguated =
      sameNameSiblings.length > 1 ? `${base}-${node.id.slice(0, 6)}` : base;

    return node.type === 'note' ? `${disambiguated}.md` : disambiguated;
  });

  return segments.join('/');
}

/**
 * Collects all non-deleted notes under a folder (or the single note itself) in tree order.
 */
export function collectSubtreeNotes(tree: VaultTreeState, rootId: NodeId | null): NoteMeta[] {
  const result: NoteMeta[] = [];

  if (rootId !== null) {
    const rootNode = tree.nodes[rootId];
    if (!rootNode || rootNode.deletedAt) return result;
    if (rootNode.type === 'note') {
      return [rootNode];
    }
  }

  const visit = (parentId: NodeId | null) => {
    for (const child of getChildren(tree, parentId)) {
      if (child.type === 'note') {
        result.push(child);
      } else {
        visit(child.id);
      }
    }
  };

  visit(rootId);
  return result;
}
