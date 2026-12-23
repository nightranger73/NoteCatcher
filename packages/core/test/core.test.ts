import { describe, expect, it } from 'vitest';
import {
  buildAssetFilename,
  collectSubtreeNotes,
  computeSha256Hex,
  createEmptyTree,
  createFolder,
  createNoteMeta,
  deleteNode,
  detectImageMimeType,
  extractAssetRefs,
  getRelativeFsPath,
  moveNode,
  parseMarkdownNote,
  renameNode,
  sanitizePathSegment,
  searchNotes,
  serializeMarkdownNote,
} from '../src/index.ts';

describe('@notecatcher/core', () => {
  it('manages hierarchical tree nodes, prevents cycles, and computes safe FS paths', () => {
    let tree = createEmptyTree();
    const rootRes = createFolder(tree, { name: 'Lavoro / Progetti: 2026', id: 'f-root' });
    tree = rootRes.tree;

    const childRes = createFolder(tree, { name: 'NoteCatcher', parentId: 'f-root', id: 'f-child' });
    tree = childRes.tree;

    const note1 = createNoteMeta(tree, {
      title: 'Architettura',
      parentId: 'f-child',
      id: 'n-111111',
    });
    tree = note1.tree;

    const note2 = createNoteMeta(tree, {
      title: 'Architettura',
      parentId: 'f-child',
      id: 'n-222222',
    });
    tree = note2.tree;

    expect(getRelativeFsPath(tree, 'n-111111')).toBe('Lavoro Progetti 2026/NoteCatcher/Architettura-n-1111.md');
    expect(getRelativeFsPath(tree, 'n-222222')).toBe('Lavoro Progetti 2026/NoteCatcher/Architettura-n-2222.md');

    expect(() => moveNode(tree, 'f-root', 'f-child')).toThrow(/descendants/);

    tree = renameNode(tree, 'n-222222', 'Roadmap');
    expect(getRelativeFsPath(tree, 'n-111111')).toBe('Lavoro Progetti 2026/NoteCatcher/Architettura.md');
    expect(getRelativeFsPath(tree, 'n-222222')).toBe('Lavoro Progetti 2026/NoteCatcher/Roadmap.md');

    const subtree = collectSubtreeNotes(tree, 'f-root');
    expect(subtree.map((n) => n.id)).toEqual(['n-111111', 'n-222222']);

    const del = deleteNode(tree, 'f-child', { soft: true });
    expect(del.affectedIds).toHaveLength(3);
    expect(collectSubtreeNotes(del.tree, 'f-root')).toEqual([]);
  });

  it('sanitizes reserved Windows names and special characters', () => {
    expect(sanitizePathSegment('CON')).toBe('_CON');
    expect(sanitizePathSegment('a<b>c:d/e\\f?g*h.')).toBe('a b c d e f g h');
    expect(sanitizePathSegment('...')).toBe('Untitled');
  });

  it('round-trips Markdown frontmatter faithfully', () => {
    const raw = serializeMarkdownNote({
      meta: {
        id: 'note-1',
        type: 'note',
        title: 'Appunti: Crittografia #1',
        parentId: 'folder-a',
        order: 3,
        tags: ['sicurezza', 'google-drive'],
        sourceUrl: 'https://example.com/article?a=1&b=2',
        createdAt: '2026-12-23T18:00:00.000Z',
        updatedAt: '2026-12-23T18:30:00.000Z',
        deletedAt: null,
        contentHash: '',
      },
      body: '# Titolo\n\nTesto con immagine ![diagram](assets/abc123.png)\n',
    });

    const parsed = parseMarkdownNote(raw);
    expect(parsed.meta.id).toBe('note-1');
    expect(parsed.meta.title).toBe('Appunti: Crittografia #1');
    expect(parsed.meta.parentId).toBe('folder-a');
    expect(parsed.meta.order).toBe(3);
    expect(parsed.meta.tags).toEqual(['sicurezza', 'google-drive']);
    expect(parsed.meta.sourceUrl).toBe('https://example.com/article?a=1&b=2');
    expect(parsed.body).toBe('# Titolo\n\nTesto con immagine ![diagram](assets/abc123.png)\n');
  });

  it('extracts asset references, computes hashes, and searches notes', async () => {
    const hash = await computeSha256Hex('hello-image');
    const filename = buildAssetFilename(hash, 'image/webp');
    expect(filename.endsWith('.webp')).toBe(true);

    const md = `Intro ![a](assets/${filename}) and <img src="./assets/second.png" /> and ![dup](assets/${filename})`;
    expect(extractAssetRefs(md)).toEqual([filename, 'second.png']);

    const notes = [
      parseMarkdownNote(`---\nid: 1\ntitle: Guida Linux\ntags: [os, tauri]\n---\nCompilazione Tauri su Linux`),
      parseMarkdownNote(`---\nid: 2\ntitle: Ricette\ntags: [cucina]\n---\nPasta al pomodoro`),
    ];
    const results = searchNotes(notes, 'tauri linux');
    expect(results).toHaveLength(1);
    expect(results[0]?.noteId).toBe('1');
  });

  it('detects image MIME types from magic bytes and rejects HTML error pages', () => {
    expect(detectImageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe('image/png');
    expect(detectImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'application/octet-stream')).toBe('image/jpeg');
    expect(
      detectImageMimeType(new TextEncoder().encode('<!DOCTYPE html><html><body>403</body></html>'), 'image/png'),
    ).toBeNull();
  });
});
