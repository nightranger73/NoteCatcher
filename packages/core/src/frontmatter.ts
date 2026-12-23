import type { NoteDocument, NoteMeta } from './types.ts';
import { generateId, nowIso } from './markdown.ts';

function escapeYamlString(value: string): string {
  if (
    value === '' ||
    /^[\s\-?:,\[\]{}#&*!|>'"%@`]/.test(value) ||
    /[\n\r:#]/.test(value) ||
    /\s$/.test(value) ||
    /^(true|false|null|~|\d+(\.\d+)?)$/i.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function unescapeYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function serializeMarkdownNote(doc: NoteDocument): string {
  const lines: string[] = ['---'];
  lines.push(`id: ${escapeYamlString(doc.meta.id)}`);
  lines.push(`title: ${escapeYamlString(doc.meta.title)}`);
  if (doc.meta.parentId) {
    lines.push(`parentId: ${escapeYamlString(doc.meta.parentId)}`);
  }
  lines.push(`order: ${doc.meta.order}`);
  lines.push(`createdAt: ${escapeYamlString(doc.meta.createdAt)}`);
  lines.push(`updatedAt: ${escapeYamlString(doc.meta.updatedAt)}`);
  if (doc.meta.sourceUrl) {
    lines.push(`sourceUrl: ${escapeYamlString(doc.meta.sourceUrl)}`);
  }
  if (doc.meta.tags.length > 0) {
    lines.push('tags:');
    for (const tag of doc.meta.tags) {
      lines.push(`  - ${escapeYamlString(tag)}`);
    }
  } else {
    lines.push('tags: []');
  }
  if (doc.meta.deletedAt) {
    lines.push(`deletedAt: ${escapeYamlString(doc.meta.deletedAt)}`);
  }
  lines.push('---', '');

  const normalizedBody = doc.body.replace(/\r\n/g, '\n');
  return lines.join('\n') + normalizedBody;
}

export function parseMarkdownNote(
  raw: string,
  defaults?: { id?: string; title?: string; parentId?: string | null },
): NoteDocument {
  const normalized = raw.replace(/\r\n/g, '\n');
  const now = nowIso();
  const frontmatterMatch = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);

  const fields: Record<string, string> = {};
  const tags: string[] = [];
  let body = normalized;

  if (frontmatterMatch) {
    const fmBlock = frontmatterMatch[1] ?? '';
    body = frontmatterMatch[2] ?? '';
    // Strip single leading blank line between frontmatter and content
    if (body.startsWith('\n')) {
      body = body.slice(1);
    }

    let inTags = false;
    for (const line of fmBlock.split('\n')) {
      if (inTags) {
        const listMatch = line.match(/^\s+-\s+(.*)$/);
        if (listMatch) {
          tags.push(unescapeYamlScalar(listMatch[1] ?? ''));
          continue;
        }
        inTags = false;
      }

      const kvMatch = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (!kvMatch) continue;
      const key = kvMatch[1]!;
      const value = kvMatch[2] ?? '';

      if (key === 'tags') {
        const trimmed = value.trim();
        if (trimmed === '' || trimmed === '[]') {
          inTags = trimmed === '';
        } else if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
          const inner = trimmed.slice(1, -1).trim();
          if (inner) {
            for (const part of inner.split(',')) {
              const cleaned = unescapeYamlScalar(part);
              if (cleaned) tags.push(cleaned);
            }
          }
        }
      } else {
        fields[key] = unescapeYamlScalar(value);
      }
    }
  }

  const parsedOrder = Number.parseInt(fields.order ?? '0', 10);

  const meta: NoteMeta = {
    id: fields.id || defaults?.id || generateId(),
    type: 'note',
    title: fields.title || defaults?.title || inferTitleFromBody(body) || 'Untitled Note',
    parentId: fields.parentId ?? defaults?.parentId ?? null,
    order: Number.isFinite(parsedOrder) ? parsedOrder : 0,
    tags,
    sourceUrl: fields.sourceUrl || undefined,
    createdAt: fields.createdAt || now,
    updatedAt: fields.updatedAt || now,
    deletedAt: fields.deletedAt || null,
    contentHash: '',
  };

  return { meta, body };
}

function inferTitleFromBody(body: string): string | null {
  const heading = body.match(/^#\s+(.+)$/m);
  return heading?.[1]?.trim() || null;
}
