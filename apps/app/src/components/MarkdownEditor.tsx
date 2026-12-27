import React, { useEffect, useRef, useState } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { oneDark } from '@codemirror/theme-one-dark';
import { searchKeymap } from '@codemirror/search';
import { convertClipboardHtmlToMarkdown } from '@notecatcher/clipper-core';
import {
  Bold,
  CheckSquare,
  Code,
  Heading2,
  ImagePlus,
  Italic,
  Link,
  List,
  Quote,
  Strikethrough,
  Table,
} from 'lucide-react';
import { useI18n } from '../lib/i18n.tsx';

interface MarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  onPasteOrDropImage: (file: File) => Promise<string | null>;
  onDownloadRemoteImage?: (url: string) => Promise<string | null>;
}

export const MarkdownEditor: React.FC<MarkdownEditorProps> = ({
  value,
  onChange,
  onPasteOrDropImage,
  onDownloadRemoteImage,
}) => {
  const { catalog } = useI18n();
  const t = catalog.editor;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const placeholderCompartmentRef = useRef(new Compartment());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const forcePlainPasteRef = useRef(false);
  const [tableHelperOpen, setTableHelperOpen] = useState(false);
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);
  const onChangeRef = useRef(onChange);
  const onImageRef = useRef(onPasteOrDropImage);
  const onDownloadImageRef = useRef(onDownloadRemoteImage);

  onChangeRef.current = onChange;
  onImageRef.current = onPasteOrDropImage;
  onDownloadImageRef.current = onDownloadRemoteImage;

  useEffect(() => {
    if (!containerRef.current) return;

    const handleImageFile = async (view: EditorView, file: File) => {
      const mdLink = await onImageRef.current(file);
      if (!mdLink) return;
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, to: pos, insert: `\n${mdLink}\n` },
      });
    };

    const localizePastedImages = async (view: EditorView, imageUrls: string[]) => {
      const downloader = onDownloadImageRef.current;
      if (!downloader || imageUrls.length === 0) return;

      const uniqueUrls = Array.from(new Set(imageUrls));
      for (const remoteUrl of uniqueUrls) {
        try {
          const filename = await downloader(remoteUrl);
          if (!filename || viewRef.current !== view) continue;

          const needle = `(${remoteUrl})`;
          const replacement = `(assets/${filename})`;
          const docText = view.state.doc.toString();
          const changes: { from: number; to: number; insert: string }[] = [];
          let searchFrom = 0;
          while (searchFrom < docText.length) {
            const idx = docText.indexOf(needle, searchFrom);
            if (idx === -1) break;
            changes.push({ from: idx, to: idx + needle.length, insert: replacement });
            searchFrom = idx + needle.length;
          }
          if (changes.length > 0) {
            view.dispatch({ changes });
          }
        } catch {
          // Keep original URL if image download fails
        }
      }
    };

    const startState = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        oneDark,
        EditorView.lineWrapping,
        placeholderCompartmentRef.current.of(placeholder(t.placeholder)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        EditorView.domEventHandlers({
          keydown(event) {
            if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'v') {
              forcePlainPasteRef.current = true;
              setTimeout(() => {
                forcePlainPasteRef.current = false;
              }, 250);
            }
            return false;
          },
          paste(event, view) {
            const clipboard = event.clipboardData;
            if (!clipboard) return false;

            const plainText = clipboard.getData('text/plain') ?? '';

            // 1. Direct clipboard image (screenshot or "Copy Image" with no text selection)
            const items = clipboard.items;
            if (items && !plainText.trim()) {
              for (const item of Array.from(items)) {
                if (item.type.startsWith('image/')) {
                  const file = item.getAsFile();
                  if (file) {
                    event.preventDefault();
                    void handleImageFile(view, file);
                    return true;
                  }
                }
              }
            }

            // 2. Ctrl+Shift+V: force raw plain-text paste
            if (forcePlainPasteRef.current) {
              forcePlainPasteRef.current = false;
              if (plainText) {
                event.preventDefault();
                const { from, to } = view.state.selection.main;
                view.dispatch({
                  changes: { from, to, insert: plainText },
                  selection: { anchor: from + plainText.length },
                });
                return true;
              }
              return false;
            }

            // 3. Smart HTML -> Markdown paste (browser articles, tables, lists, links, images)
            const html = clipboard.getData('text/html') ?? '';
            const converted = convertClipboardHtmlToMarkdown(html, plainText);
            if (converted && converted.markdown) {
              event.preventDefault();
              const { from, to } = view.state.selection.main;
              view.dispatch({
                changes: { from, to, insert: converted.markdown },
                selection: { anchor: from + converted.markdown.length },
              });
              if (converted.imageUrls.length > 0) {
                void localizePastedImages(view, converted.imageUrls);
              }
              return true;
            }

            return false;
          },
          drop(event, view) {
            const files = event.dataTransfer?.files;
            if (!files || files.length === 0) return false;
            const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
            if (imageFiles.length === 0) return false;
            event.preventDefault();
            for (const file of imageFiles) {
              void handleImageFile(view, file);
            }
            return true;
          },
        }),
      ],
    });

    const view = new EditorView({
      state: startState,
      parent: containerRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartmentRef.current.reconfigure(placeholder(t.placeholder)),
    });
  }, [t.placeholder]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  const wrapSelection = (before: string, after = '', fallbackText = '') => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to) || fallbackText;
    const insert = `${before}${selected}${after}`;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + before.length, head: from + before.length + selected.length },
    });
    view.focus();
  };

  const buildNumberedMarkdownTable = (rowsInput: number, colsInput: number): string => {
    const rows = Math.max(2, Math.min(30, Math.floor(rowsInput || 2)));
    const cols = Math.max(1, Math.min(15, Math.floor(colsInput || 1)));
    let cellNum = 1;
    const makeRow = () => {
      const cells: string[] = [];
      for (let c = 0; c < cols; c++) {
        cells.push(String(cellNum++));
      }
      return `| ${cells.join(' | ')} |`;
    };
    const header = makeRow();
    const divider = `| ${Array(cols).fill('---').join(' | ')} |`;
    const bodyRows: string[] = [];
    for (let r = 1; r < rows; r++) {
      bodyRows.push(makeRow());
    }
    return [header, divider, ...bodyRows].join('\n');
  };

  const handleInsertTable = (e: React.FormEvent) => {
    e.preventDefault();
    const view = viewRef.current;
    if (!view) return;
    const tableMd = buildNumberedMarkdownTable(tableRows, tableCols);
    const { from, to } = view.state.selection.main;
    const beforeChar = from > 0 ? view.state.sliceDoc(from - 1, from) : '';
    const prefix = beforeChar && beforeChar !== '\n' ? '\n\n' : '\n';
    const insert = `${prefix}${tableMd}\n\n`;
    const firstCellStart = from + prefix.length + 2; // position right at "1"
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: firstCellStart, head: firstCellStart + 1 },
    });
    setTableHelperOpen(false);
    view.focus();
  };

  const handleManualImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !viewRef.current) return;
    const mdLink = await onPasteOrDropImage(file);
    if (mdLink) {
      const pos = viewRef.current.state.selection.main.head;
      viewRef.current.dispatch({
        changes: { from: pos, to: pos, insert: `\n${mdLink}\n` },
      });
    }
    e.target.value = '';
  };

  return (
    <div className="flex flex-col h-full bg-[#282c34]">
      <div className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-900 border-b border-slate-800 overflow-x-auto shrink-0">
        <button
          title={t.heading}
          onClick={() => wrapSelection('## ', '', t.defaultHeading)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Heading2 className="w-4 h-4" />
        </button>
        <button
          title={t.bold}
          onClick={() => wrapSelection('**', '**', t.defaultBold)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Bold className="w-4 h-4" />
        </button>
        <button
          title={t.italic}
          onClick={() => wrapSelection('*', '*', t.defaultItalic)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Italic className="w-4 h-4" />
        </button>
        <button
          title={t.strikethrough}
          onClick={() => wrapSelection('~~', '~~', t.defaultStrikethrough)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Strikethrough className="w-4 h-4" />
        </button>
        <button
          title={t.code}
          onClick={() => wrapSelection('`', '`', t.defaultCode)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Code className="w-4 h-4" />
        </button>
        <button
          title={t.quote}
          onClick={() => wrapSelection('> ', '', t.defaultQuote)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Quote className="w-4 h-4" />
        </button>
        <button
          title={t.bulletList}
          onClick={() => wrapSelection('- ', '', t.defaultListItem)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <List className="w-4 h-4" />
        </button>
        <button
          title={t.checklist}
          onClick={() => wrapSelection('- [ ] ', '', t.defaultTask)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <CheckSquare className="w-4 h-4" />
        </button>
        <button
          title={t.link}
          onClick={() => wrapSelection('[', '](https://)', t.defaultLinkText)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
        >
          <Link className="w-4 h-4" />
        </button>
        <button
          title={t.tableBuilderTitle}
          onClick={() => setTableHelperOpen((v) => !v)}
          className={`p-1.5 rounded transition-colors ${
            tableHelperOpen
              ? 'bg-indigo-600 text-white'
              : 'hover:bg-slate-800 text-slate-300'
          }`}
        >
          <Table className="w-4 h-4" />
        </button>
        <div className="w-px h-4 bg-slate-700 mx-1" />
        <button
          title={t.insertImage}
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded hover:bg-slate-800 text-slate-300 text-sm"
        >
          <ImagePlus className="w-4 h-4 text-indigo-400" />
          <span>{t.imageButton}</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleManualImagePick}
          className="hidden"
        />
      </div>

      {tableHelperOpen && (
        <form
          onSubmit={handleInsertTable}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setTableHelperOpen(false);
              viewRef.current?.focus();
            }
          }}
          className="flex flex-wrap items-center gap-3 px-3 py-2 bg-slate-900/95 border-b border-indigo-500/40 text-sm text-slate-200 shrink-0"
        >
          <span className="font-medium text-indigo-300 flex items-center gap-1.5">
            <Table className="w-4 h-4" />
            {t.tableBuilderTitle}
          </span>
          <label className="flex items-center gap-1.5">
            <span className="text-slate-400">{t.tableRows}</span>
            <input
              type="number"
              min={2}
              max={30}
              value={tableRows}
              onChange={(e) => setTableRows(Number(e.target.value))}
              autoFocus
              className="w-16 bg-slate-950 border border-slate-700 focus:border-indigo-500 rounded px-2 py-1 text-sm text-white outline-none"
            />
          </label>
          <span className="text-slate-500">×</span>
          <label className="flex items-center gap-1.5">
            <span className="text-slate-400">{t.tableCols}</span>
            <input
              type="number"
              min={1}
              max={15}
              value={tableCols}
              onChange={(e) => setTableCols(Number(e.target.value))}
              className="w-16 bg-slate-950 border border-slate-700 focus:border-indigo-500 rounded px-2 py-1 text-sm text-white outline-none"
            />
          </label>
          <div className="flex items-center gap-1.5 ml-auto sm:ml-1">
            <button
              type="submit"
              className="px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium"
            >
              {t.insertTableBtn}
            </button>
            <button
              type="button"
              onClick={() => {
                setTableHelperOpen(false);
                viewRef.current?.focus();
              }}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm"
            >
              {t.cancelBtn}
            </button>
          </div>
        </form>
      )}

      <div ref={containerRef} className="flex-1 overflow-y-auto" />
    </div>
  );
};
