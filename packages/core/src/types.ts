export type NodeId = string;
export type AssetId = string;

export interface BaseTreeNode {
  id: NodeId;
  parentId: NodeId | null;
  order: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface FolderNode extends BaseTreeNode {
  type: 'folder';
  name: string;
}

export interface NoteMeta extends BaseTreeNode {
  type: 'note';
  title: string;
  tags: string[];
  sourceUrl?: string;
  contentHash: string;
}

export type TreeNode = FolderNode | NoteMeta;

export interface NoteDocument {
  meta: NoteMeta;
  body: string;
}

export interface AssetRecord {
  id: AssetId;
  hash: string;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: string;
}

export interface VaultTreeState {
  schemaVersion: 1;
  updatedAt: string;
  nodes: Record<NodeId, TreeNode>;
  assets: Record<AssetId, AssetRecord>;
}

export interface SearchResult {
  noteId: NodeId;
  title: string;
  snippet: string;
  score: number;
  matchedTags: string[];
}
