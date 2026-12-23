import React, { useEffect, useState } from 'react';
import { renderMarkdownSafe } from '../lib/markdownRenderer.ts';

interface MarkdownPreviewProps {
  markdown: string;
  resolveAssetUrl: (filename: string) => Promise<string | null>;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  markdown,
  resolveAssetUrl,
}) => {
  const [html, setHtml] = useState('');

  useEffect(() => {
    let cancelled = false;
    void renderMarkdownSafe(markdown, resolveAssetUrl).then((out) => {
      if (!cancelled) setHtml(out);
    });
    return () => {
      cancelled = true;
    };
  }, [markdown, resolveAssetUrl]);

  return (
    <div className="h-full overflow-y-auto bg-slate-950 px-6 py-5">
      <div className="max-w-3xl mx-auto nc-prose" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
};
