import React, { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { oneDark } from '@codemirror/theme-one-dark';
import { searchKeymap } from '@codemirror/search';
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
  Table,
} from 'lucide-react';
import { useI18n } from '../lib/i18n.tsx';

interface MarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  onPasteOrDropImage: (file: File) => Promise<string | null>;
}

export const MarkdownEditor: React.FC<MarkdownEditorProps> = ({
  value,
  onChange,
  onPasteOrDropImage,
}) => {
  const { catalog } = useI18n();
  const t = catalog.editor;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const placeholderCompartmentRef = useRef(new Compartment());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onChangeRef = useRef(onChange);
  const onImageRef = useRef(onPasteOrDropImage);

  onChangeRef.current = onChange;
  onImageRef.current = onPasteOrDropImage;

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
          paste(event, view) {
            const items = event.clipboardData?.items;
            if (!items) return false;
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
          title={t.table}
          onClick={() => wrapSelection(t.tableTemplate)}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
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

      <div ref={containerRef} className="flex-1 overflow-y-auto" />
    </div>
  );
};
