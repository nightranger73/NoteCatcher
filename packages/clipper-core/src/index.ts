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

function resolveUrl(rawUrl: string, baseUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) return trimmed;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

function pickBestImageSrc(img: Element, baseUrl: string): string {
  const lazy =
    img.getAttribute('data-src') ||
    img.getAttribute('data-original') ||
    img.getAttribute('data-lazy-src');
  if (lazy && !lazy.startsWith('data:image/svg+xml')) {
    return resolveUrl(lazy, baseUrl);
  }

  const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset');
  if (srcset) {
    const candidates = srcset
      .split(',')
      .map((entry) => entry.trim().split(/\s+/))
      .filter((parts) => Boolean(parts[0]));
    const last = candidates[candidates.length - 1];
    if (last?.[0]) {
      return resolveUrl(last[0], baseUrl);
    }
  }

  const src = img.getAttribute('src') || '';
  return resolveUrl(src, baseUrl);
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

  // Links resolved against baseUrl
  td.addRule('absoluteLinks', {
    filter: (node) => node.nodeName === 'A' && Boolean((node as Element).getAttribute('href')),
    replacement: (content, node) => {
      const el = node as Element;
      const href = resolveUrl(el.getAttribute('href') ?? '', baseUrl);
      const label = content.trim() || href;
      if (!href || href.startsWith('javascript:')) return label;
      return `[${label}](${href})`;
    },
  });

  // Images resolved & recorded for local downloading
  td.addRule('captureImages', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as Element;
      const src = pickBestImageSrc(el, baseUrl);
      if (!src) return '';
      collectedImages.add(src);
      const alt = (el.getAttribute('alt') ?? 'image').replace(/[\[\]]/g, '').trim();
      return `\n\n![${alt}](${src})\n\n`;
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
  const reader = new Readability(clone, { keepClasses: true });
  const article = reader.parse();

  const html = article?.content || doc.body?.innerHTML || '';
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
    result = result.split(`(${remoteUrl})`).join(`(assets/${filename})`);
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
