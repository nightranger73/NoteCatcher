import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import DOMPurify from 'dompurify';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
  highlight(code: string, lang: string): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        const highlighted = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
        return `<pre class="hljs"><code class="language-${escapeHtml(lang)}">${highlighted}</code></pre>`;
      } catch {
        // fallback below
      }
    }
    return `<pre class="hljs"><code>${escapeHtml(code)}</code></pre>`;
  },
});

function transformTaskLists(html: string): string {
  return html
    .replace(
      /<li>\s*\[ \]\s*/g,
      '<li class="list-none -ml-5"><input type="checkbox" disabled class="mr-2 align-middle accent-indigo-500" />',
    )
    .replace(
      /<li>\s*\[[xX]\]\s*/g,
      '<li class="list-none -ml-5"><input type="checkbox" disabled checked class="mr-2 align-middle accent-indigo-500" />',
    );
}

/**
 * Renders Markdown to sanitized HTML and resolves local `assets/<filename>` images
 * via the provided async resolver.
 */
export async function renderMarkdownSafe(
  markdown: string,
  resolveAssetUrl: (filename: string) => Promise<string | null>,
): Promise<string> {
  const rawHtml = transformTaskLists(md.render(markdown));
  const sanitized = DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ['target', 'rel', 'checked', 'disabled'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|data):|(?:\.\/)?assets\/)/i,
  });

  const parser = new DOMParser();
  const doc = parser.parseFromString(sanitized, 'text/html');

  // Make external links open safely in new tab / system browser
  for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
    const href = a.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  }

  // Resolve local assets/<filename> image tags
  const imgs = Array.from(doc.querySelectorAll('img[src]'));
  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute('src') ?? '';
      const match = src.match(/^(?:\.\/)?assets\/([A-Za-z0-9._-]+)$/);
      if (match?.[1]) {
        const resolved = await resolveAssetUrl(match[1]);
        if (resolved) {
          img.setAttribute('src', resolved);
        }
      }
    }),
  );

  return doc.body.innerHTML;
}
