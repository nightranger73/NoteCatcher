import type { NoteDocument } from '@notecatcher/core';
import { formatMessage, getEnglishCatalog } from '@notecatcher/i18n';
import { renderMarkdownSafe } from './markdownRenderer.ts';

export interface PdfExportLocaleOptions {
  lang?: string;
  intlTag?: string;
  tocTitleTemplate?: string;
  updatedLabelTemplate?: string;
  sourceLabel?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function buildPrintableHtml(
  title: string,
  notes: NoteDocument[],
  resolveAssetUrl: (filename: string) => Promise<string | null>,
  localeOpts?: PdfExportLocaleOptions,
): Promise<string> {
  const defaults = getEnglishCatalog().pdf;
  const lang = localeOpts?.lang ?? 'en';
  const intlTag = localeOpts?.intlTag ?? 'en-US';
  const tocTpl = localeOpts?.tocTitleTemplate ?? defaults.tocTitle;
  const updatedTpl = localeOpts?.updatedLabelTemplate ?? defaults.updatedLabel;
  const sourceLabel = localeOpts?.sourceLabel ?? defaults.sourceLabel;

  const renderedSections = await Promise.all(
    notes.map(async (doc, idx) => {
      const html = await renderMarkdownSafe(doc.body, resolveAssetUrl);
      const tagsHtml =
        doc.meta.tags.length > 0
          ? `<div class="meta-tags">${doc.meta.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join(' ')}</div>`
          : '';
      const sourceHtml = doc.meta.sourceUrl
        ? `<div class="meta-source">${escapeHtml(sourceLabel)} <a href="${escapeHtml(doc.meta.sourceUrl)}">${escapeHtml(doc.meta.sourceUrl)}</a></div>`
        : '';
      const formattedDate = new Date(doc.meta.updatedAt).toLocaleString(intlTag);

      return `
        <article class="note-section ${idx > 0 ? 'page-break' : ''}" id="note-${idx}">
          <header class="note-header">
            <h1 class="note-title">${escapeHtml(doc.meta.title)}</h1>
            <div class="note-meta">
              <span>${escapeHtml(formatMessage(updatedTpl, { date: formattedDate }))}</span>
              ${sourceHtml}
              ${tagsHtml}
            </div>
          </header>
          <div class="note-content">${html}</div>
        </article>
      `;
    }),
  );

  const tocHtml =
    notes.length > 1
      ? `
      <nav class="toc">
        <h2>${escapeHtml(formatMessage(tocTpl, { title }))}</h2>
        <ol>
          ${notes.map((n, i) => `<li><a href="#note-${i}">${escapeHtml(n.meta.title)}</a></li>`).join('\n')}
        </ol>
      </nav>
    `
      : '';

  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)} — NoteCatcher</title>
  <style>
    @page {
      size: A4;
      margin: 18mm 16mm;
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      line-height: 1.65;
      font-size: 11pt;
      margin: 0;
      padding: 0;
    }
    .toc {
      margin-bottom: 24pt;
      padding: 14pt 18pt;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6pt;
      page-break-after: always;
    }
    .toc h2 { margin-top: 0; font-size: 14pt; color: #1e293b; }
    .toc ol { margin: 0; padding-left: 18pt; }
    .toc li { margin: 4pt 0; }
    .toc a { color: #3730a3; text-decoration: none; }
    .page-break { page-break-before: always; }
    .note-header {
      border-bottom: 1.5pt solid #cbd5e1;
      padding-bottom: 8pt;
      margin-bottom: 14pt;
    }
    .note-title {
      font-size: 20pt;
      margin: 0 0 6pt 0;
      color: #0f172a;
    }
    .note-meta {
      font-size: 8.5pt;
      color: #475569;
      display: flex;
      flex-direction: column;
      gap: 3pt;
    }
    .tag {
      display: inline-block;
      background: #eef2ff;
      color: #3730a3;
      padding: 1pt 6pt;
      border-radius: 999px;
      margin-right: 4pt;
    }
    h1, h2, h3, h4 {
      color: #0f172a;
      page-break-after: avoid;
      break-after: avoid;
    }
    h1 { font-size: 16pt; margin-top: 16pt; }
    h2 { font-size: 13.5pt; margin-top: 14pt; }
    h3 { font-size: 11.5pt; margin-top: 12pt; }
    p { margin: 0 0 9pt 0; }
    a { color: #3730a3; }
    blockquote {
      border-left: 3pt solid #4f46e5;
      margin: 10pt 0;
      padding: 4pt 10pt;
      background: #f8fafc;
      color: #334155;
    }
    pre {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 4pt;
      padding: 8pt 10pt;
      overflow-x: auto;
      font-size: 9pt;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 9.5pt;
    }
    :not(pre) > code {
      background: #f1f5f9;
      padding: 1pt 3pt;
      border-radius: 3pt;
      color: #be185d;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 10pt 0;
      font-size: 9.5pt;
      break-inside: avoid;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 5pt 7pt;
      text-align: left;
    }
    th { background: #f1f5f9; font-weight: 600; }
    img {
      max-width: 100%;
      height: auto;
      border-radius: 4pt;
      margin: 8pt 0;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    hr { border: none; border-top: 1px solid #cbd5e1; margin: 14pt 0; }
  </style>
</head>
<body>
  ${tocHtml}
  ${renderedSections.join('\n')}
</body>
</html>`;
}

/**
 * Triggers native Print-to-PDF dialog across Linux (WebKitGTK), Windows (WebView2),
 * Android (PrintManager), and desktop browsers using an isolated print iframe.
 */
export async function exportNotesToPdf(
  title: string,
  notes: NoteDocument[],
  resolveAssetUrl: (filename: string) => Promise<string | null>,
  localeOpts?: PdfExportLocaleOptions,
): Promise<string> {
  const html = await buildPrintableHtml(title, notes, resolveAssetUrl, localeOpts);

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  await new Promise<void>((resolve) => {
    iframe.onload = () => resolve();
    iframe.srcdoc = html;
  });

  // Give embedded images a tick to decode before printing
  await new Promise((r) => setTimeout(r, 150));

  try {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
  } finally {
    setTimeout(() => {
      iframe.remove();
    }, 2000);
  }

  return html;
}
