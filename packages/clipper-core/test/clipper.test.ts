import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import {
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
});
