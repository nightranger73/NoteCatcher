import type { NoteDocument, SearchResult } from './types.ts';

export function searchNotes(notes: NoteDocument[], rawQuery: string): SearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const terms = query.split(/\s+/).filter(Boolean);
  const results: SearchResult[] = [];

  for (const doc of notes) {
    if (doc.meta.deletedAt) continue;

    const titleLower = doc.meta.title.toLowerCase();
    const bodyLower = doc.body.toLowerCase();
    const tagsLower = doc.meta.tags.map((t) => t.toLowerCase());

    let score = 0;
    let allMatched = true;
    const matchedTags = new Set<string>();
    let firstBodyMatchIndex = -1;

    for (const term of terms) {
      let termMatched = false;

      if (titleLower.includes(term)) {
        score += titleLower === term ? 20 : 10;
        termMatched = true;
      }

      doc.meta.tags.forEach((tag, idx) => {
        if (tagsLower[idx]?.includes(term)) {
          score += 6;
          matchedTags.add(tag);
          termMatched = true;
        }
      });

      const bodyIdx = bodyLower.indexOf(term);
      if (bodyIdx !== -1) {
        score += 3;
        if (firstBodyMatchIndex === -1 || bodyIdx < firstBodyMatchIndex) {
          firstBodyMatchIndex = bodyIdx;
        }
        termMatched = true;
      }

      if (!termMatched) {
        allMatched = false;
        break;
      }
    }

    if (allMatched && score > 0) {
      results.push({
        noteId: doc.meta.id,
        title: doc.meta.title,
        snippet: buildSnippet(doc.body, firstBodyMatchIndex),
        score,
        matchedTags: Array.from(matchedTags),
      });
    }
  }

  return results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}

function buildSnippet(body: string, matchIndex: number, radius = 70): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  if (matchIndex < 0) {
    return flat.length > radius * 2 ? `${flat.slice(0, radius * 2)}…` : flat;
  }
  const start = Math.max(0, matchIndex - radius);
  const end = Math.min(flat.length, matchIndex + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, end)}${suffix}`;
}
