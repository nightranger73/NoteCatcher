import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

export type ClipMode = 'article' | 'full-page' | 'selection' | 'element';

export interface ExtractedClip {
  title: string;
  sourceUrl: string;
  byline?: string;
  markdown: string;
  imageUrls: string[];
}

export interface DecodedDataUri {
  mimeType: string;
  bytes: Uint8Array;
}

const LAZY_SRC_ATTRS = [
  'data-nc-current-src',
  'data-src',
  'data-original',
  'data-lazy-src',
  'data-actualsrc',
  'data-hi-res-src',
  'data-url',
  'data-image',
];

function isPlaceholderImageUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  if (!lower) return true;
  if (lower.startsWith('data:image/svg+xml')) return true;
  if (lower.startsWith('data:image/gif;base64,r0lgodlh')) return true; // 1x1 transparent gif
  if (lower === 'about:blank') return true;
  return false;
}

function resolveUrl(rawUrl: string, baseUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (!baseUrl) return trimmed;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

function encodeMarkdownUrl(url: string): string {
  if (url.startsWith('data:')) return url;
  return url.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function pickBestFromSrcset(srcset: string, baseUrl: string): string {
  const candidates = srcset
    .split(',')
    .map((entry) => {
      const parts = entry.trim().split(/\s+/);
      const url = parts[0] ?? '';
      const descriptor = parts[1] ?? '';
      let weight = 1;
      if (descriptor.endsWith('w')) {
        weight = Number.parseFloat(descriptor) || 1;
      } else if (descriptor.endsWith('x')) {
        weight = (Number.parseFloat(descriptor) || 1) * 1000;
      }
      return { url, weight };
    })
    .filter((c) => Boolean(c.url) && !isPlaceholderImageUrl(c.url));

  if (candidates.length === 0) return '';
  candidates.sort((a, b) => a.weight - b.weight);
  const best = candidates[candidates.length - 1];
  return best ? resolveUrl(best.url, baseUrl) : '';
}

function pickBestImageSrc(img: Element, baseUrl: string): string {
  // 1. Check lazy-load attributes & live-captured currentSrc
  for (const attr of LAZY_SRC_ATTRS) {
    const val = img.getAttribute(attr);
    if (val && !isPlaceholderImageUrl(val)) {
      return resolveUrl(val, baseUrl);
    }
  }

  // 2. Check data-srcset / srcset on the img element
  const ownSrcset = img.getAttribute('data-srcset') || img.getAttribute('srcset');
  if (ownSrcset) {
    const picked = pickBestFromSrcset(ownSrcset, baseUrl);
    if (picked) return picked;
  }

  // 3. Check parent <picture> <source srcset="..."> (prefer non-AVIF/fallback or highest res)
  const parent = img.parentElement;
  if (parent && parent.nodeName.toUpperCase() === 'PICTURE') {
    const sources = Array.from(parent.querySelectorAll('source'));
    for (const source of sources) {
      const s = source.getAttribute('data-srcset') || source.getAttribute('srcset');
      if (s) {
        const picked = pickBestFromSrcset(s, baseUrl);
        if (picked) return picked;
      }
    }
  }

  // 4. Standard src attribute
  const src = img.getAttribute('src') || '';
  if (src && !isPlaceholderImageUrl(src)) {
    return resolveUrl(src, baseUrl);
  }
  return src ? resolveUrl(src, baseUrl) : '';
}

/**
 * Normalizes lazy-loaded images, <picture> sources, and <noscript> image fallbacks
 * directly onto <img src="..."> BEFORE Readability or Turndown runs, so Readability
 * never strips lazy images or loses <picture>/<data-src> URLs.
 */
export function normalizeDocumentImages(root: Document | Element, baseUrl: string): void {
  // Unwrap <noscript> containing an <img> when sites hide real images inside noscript
  const noscripts = Array.from(root.querySelectorAll('noscript'));
  for (const ns of noscripts) {
    const text = ns.textContent ?? '';
    if (/<img\b/i.test(text)) {
      const ownerDoc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
      if (ownerDoc) {
        const wrapper = ownerDoc.createElement('div');
        wrapper.innerHTML = text;
        const innerImg = wrapper.querySelector('img');
        if (innerImg) {
          const prev = ns.previousElementSibling;
          if (prev && prev.nodeName.toUpperCase() === 'IMG') {
            const prevSrc = prev.getAttribute('src') ?? '';
            if (isPlaceholderImageUrl(prevSrc)) {
              const realSrc = pickBestImageSrc(innerImg, baseUrl);
              if (realSrc) prev.setAttribute('src', realSrc);
            }
          } else {
            const realSrc = pickBestImageSrc(innerImg, baseUrl);
            if (realSrc) {
              innerImg.setAttribute('src', realSrc);
              ns.parentNode?.insertBefore(innerImg, ns);
            }
          }
        }
      }
    }
  }

  // Materialize resolved URL onto every <img> src attribute
  const imgs = Array.from(root.querySelectorAll('img'));
  for (const img of imgs) {
    const best = pickBestImageSrc(img, baseUrl);
    if (best) {
      img.setAttribute('src', best);
      img.removeAttribute('srcset');
      img.removeAttribute('data-srcset');
    }
  }
}

function createTurndownService(baseUrl: string, collectedImages: Set<string>): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
  });

  // Remove non-content elements
  td.remove(['script', 'style', 'noscript', 'iframe', 'button', 'form', 'input']);

  // Strikethrough (GFM)
  td.addRule('strikethrough', {
    filter: ['del', 's'],
    replacement: (content) => (content ? `~~${content}~~` : ''),
  });

  // Preserve code block language class
  td.addRule('fencedCodeWithLang', {
    filter: (node) => node.nodeName === 'PRE' && Boolean(node.firstChild?.nodeName === 'CODE'),
    replacement: (_content, node) => {
      const codeNode = node.firstChild as Element;
      const className = codeNode.getAttribute?.('class') ?? '';
      const langMatch = className.match(/(?:language|lang)-([a-z0-9_+-]+)/i);
      const lang = langMatch?.[1] ?? '';
      const codeText = codeNode.textContent ?? '';
      return `\n\n\`\`\`${lang}\n${codeText.replace(/\n$/, '')}\n\`\`\`\n\n`;
    },
  });

  // GFM Tables
  td.addRule('gfmTable', {
    filter: 'table',
    replacement: (_content, node) => {
      const table = node as Element;
      const rows = Array.from(table.querySelectorAll('tr'));
      if (rows.length === 0) return '';

      const matrix = rows.map((row) =>
        Array.from(row.querySelectorAll('th, td')).map((cell) =>
          (cell.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'),
        ),
      );
      const colCount = Math.max(...matrix.map((r) => r.length), 0);
      if (colCount === 0) return '';

      const normalizeRow = (r: string[]) => {
        const padded = [...r];
        while (padded.length < colCount) padded.push('');
        return `| ${padded.join(' | ')} |`;
      };

      const header = normalizeRow(matrix[0] ?? []);
      const divider = `| ${Array(colCount).fill('---').join(' | ')} |`;
      const bodyRows = matrix.slice(1).map(normalizeRow);
      return `\n\n${[header, divider, ...bodyRows].join('\n')}\n\n`;
    },
  });

  // Links resolved against baseUrl (avoid breaking embedded images inside links)
  td.addRule('absoluteLinks', {
    filter: (node) => node.nodeName === 'A' && Boolean((node as Element).getAttribute('href')),
    replacement: (content, node) => {
      const el = node as Element;
      const href = resolveUrl(el.getAttribute('href') ?? '', baseUrl);
      const label = content.trim() || href;
      if (!href || href.startsWith('javascript:')) return label;
      if (label.includes('![')) {
        // Keep image standalone rather than wrapping multi-line markdown image inside link syntax
        return `\n\n${label}\n\n`;
      }
      return `[${label}](${encodeMarkdownUrl(href)})`;
    },
  });

  // Images resolved & recorded for local downloading
  td.addRule('captureImages', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as Element;
      const src = pickBestImageSrc(el, baseUrl);
      if (!src || isPlaceholderImageUrl(src)) return '';
      const encoded = encodeMarkdownUrl(src);
      collectedImages.add(encoded);
      const alt = (el.getAttribute('alt') ?? 'image').replace(/[\[\]\r\n]/g, ' ').trim() || 'image';
      return `\n\n![${alt}](${encoded})\n\n`;
    },
  });

  return td;
}

export function htmlToMarkdownWithImages(
  html: string,
  baseUrl: string,
): { markdown: string; imageUrls: string[] } {
  const imageSet = new Set<string>();
  const td = createTurndownService(baseUrl, imageSet);
  const rawMd = td.turndown(html);
  const cleaned = rawMd.replace(/\n{3,}/g, '\n\n').trim();
  return {
    markdown: cleaned,
    imageUrls: Array.from(imageSet),
  };
}

export function extractArticleFromDocument(doc: Document, pageUrl: string): ExtractedClip {
  const clone = doc.cloneNode(true) as Document;
  normalizeDocumentImages(clone, pageUrl);
  const reader = new Readability(clone, { keepClasses: true });
  const article = reader.parse();

  const html = article?.content || clone.body?.innerHTML || '';
  const title = (article?.title || doc.title || pageUrl).trim();
  const { markdown, imageUrls } = htmlToMarkdownWithImages(html, pageUrl);

  const headerLines = [`# ${title}`, ''];
  if (article?.byline) {
    headerLines.push(`> Author: ${article.byline.trim()}`);
  }
  headerLines.push(`> Source: [${pageUrl}](${pageUrl})`, '');

  return {
    title,
    sourceUrl: pageUrl,
    byline: article?.byline ?? undefined,
    markdown: `${headerLines.join('\n')}\n${markdown}`,
    imageUrls,
  };
}

export function extractFullPageFromDocument(doc: Document, pageUrl: string): ExtractedClip {
  const title = (doc.title || pageUrl).trim();
  const bodyClone = doc.body.cloneNode(true) as HTMLElement;
  normalizeDocumentImages(bodyClone, pageUrl);
  for (const selector of ['script', 'style', 'noscript', 'nav', 'footer', 'iframe']) {
    for (const el of Array.from(bodyClone.querySelectorAll(selector))) {
      el.remove();
    }
  }
  const { markdown, imageUrls } = htmlToMarkdownWithImages(bodyClone.innerHTML, pageUrl);
  return {
    title,
    sourceUrl: pageUrl,
    markdown: `# ${title}\n\n> Source: [${pageUrl}](${pageUrl})\n\n${markdown}`,
    imageUrls,
  };
}

export function extractHtmlFragment(
  fragmentHtml: string,
  title: string,
  pageUrl: string,
): ExtractedClip {
  const { markdown, imageUrls } = htmlToMarkdownWithImages(fragmentHtml, pageUrl);
  return {
    title: title.trim() || 'Web Clip',
    sourceUrl: pageUrl,
    markdown: `# ${title.trim() || 'Web Clip'}\n\n> Source: [${pageUrl}](${pageUrl})\n\n${markdown}`,
    imageUrls,
  };
}

export function rewriteMarkdownImageUrls(
  markdown: string,
  urlToAssetFilename: Record<string, string>,
): string {
  let result = markdown;
  for (const [remoteUrl, filename] of Object.entries(urlToAssetFilename)) {
    const encoded = encodeMarkdownUrl(remoteUrl);
    result = result.split(`(${encoded})`).join(`(assets/${filename})`);
    if (encoded !== remoteUrl) {
      result = result.split(`(${remoteUrl})`).join(`(assets/${filename})`);
    }
  }
  return result;
}

export function decodeDataUri(dataUri: string): DecodedDataUri | null {
  const match = dataUri.match(/^data:([^;,]+)?;base64,(.+)$/i);
  if (!match?.[2]) return null;
  const mimeType = match[1] || 'image/png';
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { mimeType, bytes };
}

const RICH_HTML_TAG_RE =
  /<(h[1-6]|strong|b|em|i|a|ul|ol|li|table|blockquote|pre|code|img|del|s|hr|figure)\b/i;

/**
 * Converts rich `text/html` copied from a web browser into clean GFM Markdown + image URLs.
 * Returns `null` when the clipboard HTML comes from a code editor (e.g. VS Code / CodeMirror)
 * or has no semantic formatting tags, so the editor falls back to raw `text/plain`.
 */
export function convertClipboardHtmlToMarkdown(
  rawHtml: string,
  _plainText?: string,
): { markdown: string; imageUrls: string[] } | null {
  if (!rawHtml || !rawHtml.trim()) return null;

  // Detect optional SourceURL from Windows CF_HTML header or <base href="...">
  const sourceUrlMatch = rawHtml.match(/^\s*SourceURL:(\S+)/im);
  const baseHrefMatch = rawHtml.match(/<base\b[^>]*href=["']([^"']+)["']/i);
  const baseUrl = sourceUrlMatch?.[1]?.trim() || baseHrefMatch?.[1]?.trim() || '';

  // Unwrap Windows/Chromium CF_HTML fragment markers if present
  let fragment = rawHtml;
  const startIdx = fragment.indexOf('<!--StartFragment-->');
  const endIdx = fragment.indexOf('<!--EndFragment-->');
  if (startIdx !== -1 && endIdx > startIdx) {
    fragment = fragment.slice(startIdx + '<!--StartFragment-->'.length, endIdx);
  }

  // Skip code-editor syntax-highlighted copies so pasted code or raw Markdown stays intact
  if (
    /class=["'][^"']*\bcm-(line|content)\b/i.test(fragment) ||
    /<meta\b[^>]*name=["']generator["'][^>]*content=["'][^"']*vscode/i.test(rawHtml)
  ) {
    return null;
  }

  // Only convert when genuine rich HTML formatting tags are present
  if (!RICH_HTML_TAG_RE.test(fragment)) {
    return null;
  }

  const { markdown, imageUrls } = htmlToMarkdownWithImages(fragment, baseUrl);
  if (!markdown) return null;

  return { markdown, imageUrls };
}
