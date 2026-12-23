const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

export function mimeTypeToExtension(mimeType: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_TO_EXT[normalized] ?? 'bin';
}

export function extensionToMimeType(filenameOrExt: string): string {
  const ext = filenameOrExt.includes('.')
    ? filenameOrExt.split('.').pop()?.toLowerCase() ?? ''
    : filenameOrExt.toLowerCase();
  return EXT_TO_MIME[ext] ?? 'application/octet-stream';
}

export function buildAssetFilename(hash: string, mimeType: string): string {
  const ext = mimeTypeToExtension(mimeType);
  return `${hash.slice(0, 32)}.${ext}`;
}

export async function computeSha256Hex(input: Uint8Array | string): Promise<string> {
  const raw = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const bytes = new Uint8Array(raw.byteLength);
  bytes.set(raw);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Extracts unique relative asset filenames referenced in Markdown or inline HTML img tags.
 */
export function extractAssetRefs(markdown: string): string[] {
  const refs = new Set<string>();

  const mdImageRegex = /!\[[^\]]*\]\(\s*(?:\.\/)?assets\/([A-Za-z0-9._-]+)(?:\s+"[^"]*")?\s*\)/g;
  for (const match of markdown.matchAll(mdImageRegex)) {
    if (match[1]) refs.add(match[1]);
  }

  const htmlImgRegex = /<img[^>]+src=["'](?:\.\/)?assets\/([A-Za-z0-9._-]+)["']/gi;
  for (const match of markdown.matchAll(htmlImgRegex)) {
    if (match[1]) refs.add(match[1]);
  }

  return Array.from(refs);
}
