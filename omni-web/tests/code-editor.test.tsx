import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { CodeField } from '@/components/shared/CodeField';
import { CodeEditor } from '@/modules/agentic-ai/CodeEditor';
import * as loader from '@/modules/agentic-ai/codeEditorLoader';

beforeEach(() => {
  setAppLocale('en');
  vi.restoreAllMocks();
});

const content = () => screen.getByRole('textbox', { name: 'Code' });
const view = () => EditorView.findFromDOM(content())!;

describe('the shared code editor', () => {
  it('edits JavaScript left to right and keeps the loaded value out of the undo history', () => {
    const onChange = vi.fn();
    const { rerender } = render(<CodeEditor value="" onChange={onChange} label="Code" language="javascript" />);
    rerender(<CodeEditor value="return args;" onChange={onChange} label="Code" language="javascript" />);
    expect(content()).toHaveTextContent('return args;');
    expect(content().closest('[dir="ltr"]')).not.toBeNull();
    undo(view());
    expect(view().state.doc.toString()).toBe('return args;');
  });

  it('falls back to a plain area when the editor cannot load', async () => {
    vi.spyOn(loader, 'loadCodeEditor').mockRejectedValue(new Error('chunk'));
    const onChange = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <CodeField value="" onChange={onChange} label="Code" />
      </I18nextProvider>,
    );
    const area = await screen.findByRole('textbox', { name: 'Code' });
    expect(area.tagName).toBe('TEXTAREA');
    await userEvent.type(area, 'a');
    expect(onChange).toHaveBeenLastCalledWith('a');
  });
});
