import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';

function languageFor(path: string): Extension {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts':
    case 'tsx':
      return javascript({ typescript: true, jsx: ext === 'tsx' });
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return javascript({ jsx: ext === 'jsx' });
    case 'html':
    case 'htm':
      return html();
    case 'css':
      return css();
    case 'json':
      return json();
    case 'md':
    case 'mdx':
      return markdown();
    case 'py':
      return python();
    default:
      return [];
  }
}

const szraiTheme = EditorView.theme(
  {
    '&': { backgroundColor: 'transparent', color: '#e9ebf4', fontSize: '12.8px', height: '100%' },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, "Cascadia Code", "JetBrains Mono", Consolas, monospace',
      lineHeight: '1.65',
      padding: '10px 0 40px',
    },
    '.cm-content': { caretColor: '#9faeff', padding: '0' },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      borderRight: '1px solid #222834',
      color: '#727d91',
      paddingRight: '6px',
    },
    '.cm-activeLine': { backgroundColor: 'rgba(159, 174, 255,0.045)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#9faeff' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(159, 174, 255,0.16)',
    },
    '.cm-cursor': { borderLeftColor: '#9faeff', borderLeftWidth: '2px' },
    '.cm-foldPlaceholder': { backgroundColor: '#1b202b', border: '1px solid #303849', color: '#a4adbf' },
    '.cm-tooltip': { backgroundColor: '#151923', border: '1px solid #303849', borderRadius: '8px' },
    '.cm-panels': { backgroundColor: '#10131a', color: '#e9ebf4' },
  },
  { dark: true },
);

export function CodeEditor({
  path,
  value,
  onChange,
  onSave,
  readOnly,
}: {
  path: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  readOnly?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editableRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const readOnlyRef = useRef(!!readOnly);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  readOnlyRef.current = !!readOnly;

  useEffect(() => {
    if (!hostRef.current) return;
    // Recreate the editor per file: fresh language, caret, selection and undo history.
    // (Replacing the doc via dispatch would let Ctrl+Z restore the previous file's text.)
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          oneDark,
          szraiTheme,
          languageFor(path),
          editableRef.current.of(EditorView.editable.of(!readOnlyRef.current)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
          ]),
        ],
      }),
      parent: hostRef.current,
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (value !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: editableRef.current.reconfigure(EditorView.editable.of(!readOnly)) });
  }, [readOnly]);

  return <div className="cm-host" ref={hostRef} />;
}
