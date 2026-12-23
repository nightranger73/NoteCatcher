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

/**
 * Sniffs real image MIME type from magic bytes, falling back to HTTP Content-Type and URL extension.
 * Returns null if the bytes look like an HTML error page instead of an image.
 */
export function detectImageMimeType(
  bytes: Uint8Array,
  headerContentType?: string | null,
  sourceUrl?: string,
): string | null {
  if (bytes.byteLength < 4) return null;

  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  // AVIF: ....ftypavif / ftypavis
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69
  ) {
    return 'image/avif';
  }

  // Check text-based SVG or reject HTML error responses
  const headText = new TextDecoder().decode(bytes.subarray(0, Math.min(256, bytes.byteLength))).trimStart().toLowerCase();
  if (headText.startsWith('<!doctype html') || headText.startsWith('<html')) {
    return null;
  }
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'image/svg+xml';
  }

  const normalizedHeader = headerContentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalizedHeader.startsWith('image/')) {
    return normalizedHeader;
  }

  if (sourceUrl) {
    try {
      const pathname = new URL(sourceUrl).pathname;
      const fromUrl = extensionToMimeType(pathname);
      if (fromUrl.startsWith('image/')) return fromUrl;
    } catch {
      // ignore invalid URL
    }
  }

  return null;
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
