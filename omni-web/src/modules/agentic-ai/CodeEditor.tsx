import { useEffect, useRef } from 'react';
import { python } from '@codemirror/lang-python';
import { EditorState } from '@codemirror/state';
import { EditorView, basicSetup } from 'codemirror';
import type { CodeEditorProps } from './codeEditorLoader';

/** CodeMirror 6 with Python highlighting and completion; the code is always left-to-right. */
export function CodeEditor({ value, onChange, label, language, describedBy }: CodeEditorProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // One editor per mount and language; the latest value is read through `value` below.
  useEffect(() => {
    if (!host.current) return undefined;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: view.current?.state.doc.toString() ?? '',
        extensions: [
          basicSetup,
          ...(language === 'python' ? [python()] : []),
          EditorView.contentAttributes.of({
            'aria-label': label,
            ...(describedBy ? { 'aria-describedby': describedBy } : {}),
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.theme({
            '&': { fontSize: '13px', minHeight: '260px' },
            '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [language, label, describedBy]);

  // The form's value wins (a loaded tool, a reset): replace the document when they differ.
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.toString();
    if (current !== value) editor.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value, language, label, describedBy]);

  return (
    <div
      ref={host}
      dir="ltr"
      className="overflow-hidden rounded-[8px] border border-[var(--omni-border-input)] focus-within:border-[var(--omni-primary)] focus-within:ring-2 focus-within:ring-[var(--omni-primary)]/25"
    />
  );
}
