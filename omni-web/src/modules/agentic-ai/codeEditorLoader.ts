import type { ComponentType } from 'react';

export interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  /** The editor's accessible name. */
  label: string;
  /** `python` (the only runnable language today). */
  language: string;
  /** Linked with `aria-describedby` (an error under the editor). */
  describedBy?: string;
}

export type CodeEditorComponent = ComponentType<CodeEditorProps>;

/**
 * The code editor (CodeMirror 6, MIT) in its own chunk: loaded only when a custom tool's
 * language is chosen, never in the main bundle (design §12, code splitting).
 */
export function loadCodeEditor(): Promise<CodeEditorComponent> {
  return import('./CodeEditor').then((m) => m.CodeEditor);
}
