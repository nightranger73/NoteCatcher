import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import {
  convertClipboardHtmlToMarkdown,
  decodeDataUri,
  extractArticleFromDocument,
  extractHtmlFragment,
  rewriteMarkdownImageUrls,
} from '../src/index.ts';

describe('@notecatcher/clipper-core', () => {
  it('extracts article Markdown, tables, code blocks, and images with resolved URLs', () => {
    const { document } = parseHTML(`<!doctype html>
      <html>
        <head><title>Guida NoteCatcher</title></head>
        <body>
          <nav>Menu da ignorare</nav>
          <article>
            <h1>Guida NoteCatcher</h1>
            <p>Questo articolo spiega come catturare <strong>testo formattato</strong> e immagini dal web.</p>
            <p>Un secondo paragrafo abbastanza lungo per far riconoscere correttamente il corpo principale a Readability e verificare la formattazione Markdown.</p>
            <img src="/img/diagram.png" alt="Schema architettura" />
            <pre><code class="language-ts">const x = 42;</code></pre>
            <table>
              <tr><th>Piattaforma</th><th>Stato</th></tr>
              <tr><td>Linux</td><td>OK</td></tr>
              <tr><td>Android</td><td>OK</td></tr>
            </table>
          </article>
        </body>
      </html>`);

    const clip = extractArticleFromDocument(document as unknown as Document, 'https://docs.example.com/guide');
    expect(clip.title).toBe('Guida NoteCatcher');
    expect(clip.imageUrls).toContain('https://docs.example.com/img/diagram.png');
    expect(clip.markdown).toContain('**testo formattato**');
    expect(clip.markdown).toContain('```ts');
    expect(clip.markdown).toContain('| Piattaforma | Stato |');

    const rewritten = rewriteMarkdownImageUrls(clip.markdown, {
      'https://docs.example.com/img/diagram.png': 'abc123.png',
    });
    expect(rewritten).toContain('![Schema architettura](assets/abc123.png)');
  });

  it('extracts partial HTML selection and decodes data URIs', () => {
    const clip = extractHtmlFragment(
      '<h2>Sezione scelta</h2><p>Testo <del>vecchio</del> e <img data-src="https://cdn.site/pic.webp" alt="foto"></p>',
      'Selezione Pagina',
      'https://cdn.site/post',
    );
    expect(clip.markdown).toContain('## Sezione scelta');
    expect(clip.markdown).toContain('~~vecchio~~');
    expect(clip.imageUrls).toEqual(['https://cdn.site/pic.webp']);

    const decoded = decodeDataUri('data:image/png;base64,iVBORw0KGgo=');
    expect(decoded?.mimeType).toBe('image/png');
    expect(decoded?.bytes.byteLength).toBeGreaterThan(0);
  });

  it('preserves lazy-loaded data-src, <picture> srcset, linked images, and URLs with parentheses through Readability', () => {
    const { document } = parseHTML(`<!doctype html>
      <html>
        <head><title>Lazy Images Test</title></head>
        <body>
          <article>
            <h1>Modern Web Page</h1>
            <p>First long paragraph describing the article content in detail so Mozilla Readability detects this section as the primary article body without dropping media.</p>
            <picture>
              <source srcset="https://cdn.example.com/hero-400.webp 400w, https://cdn.example.com/hero-1200.webp 1200w" />
              <img src="data:image/svg+xml,<svg/>" alt="Hero Banner" />
            </picture>
            <p>Second paragraph with a linked Wikipedia image containing parentheses in its URL.</p>
            <a href="https://example.com/gallery">
              <img data-src="https://upload.example.org/Foo_(bar).jpg" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Linked Photo" />
            </a>
          </article>
        </body>
      </html>`);

    const clip = extractArticleFromDocument(document as unknown as Document, 'https://blog.example.com/post');
    expect(clip.imageUrls).toContain('https://cdn.example.com/hero-1200.webp');
    expect(clip.imageUrls).toContain('https://upload.example.org/Foo_%28bar%29.jpg');
    expect(clip.markdown).toContain('![Hero Banner](https://cdn.example.com/hero-1200.webp)');
    expect(clip.markdown).toContain('![Linked Photo](https://upload.example.org/Foo_%28bar%29.jpg)');

    const rewritten = rewriteMarkdownImageUrls(clip.markdown, {
      'https://cdn.example.com/hero-1200.webp': 'hero123.webp',
      'https://upload.example.org/Foo_%28bar%29.jpg': 'photo456.jpg',
    });
    expect(rewritten).toContain('![Hero Banner](assets/hero123.webp)');
    expect(rewritten).toContain('![Linked Photo](assets/photo456.jpg)');
  });

  it('converts rich browser clipboard HTML to Markdown and ignores plain/code-editor copies', () => {
    const cfHtml = [
      'Version:0.9',
      'SourceURL:https://example.org/blog/post',
      '<html><body><!--StartFragment-->',
      '<h2>Titolo Articolo</h2>',
      '<p>Testo con <strong>grassetto</strong> e <a href="/docs">link relativo</a>.</p>',
      '<img src="/images/chart.png" alt="Grafico" />',
      '<!--EndFragment--></body></html>',
    ].join('\n');

    const res = convertClipboardHtmlToMarkdown(cfHtml, 'Titolo Articolo');
    expect(res).not.toBeNull();
    expect(res?.markdown).toContain('## Titolo Articolo');
    expect(res?.markdown).toContain('**grassetto**');
    expect(res?.markdown).toContain('[link relativo](https://example.org/docs)');
    expect(res?.imageUrls).toEqual(['https://example.org/images/chart.png']);

    // Plain unformatted HTML falls back to text/plain (returns null)
    expect(convertClipboardHtmlToMarkdown('<div><span># Raw markdown *text*</span></div>')).toBeNull();

    // CodeMirror / VS Code copies fall back to text/plain (returns null)
    expect(
      convertClipboardHtmlToMarkdown('<div class="cm-line"><b>const</b> x = 1;</div>'),
    ).toBeNull();
  });
});
