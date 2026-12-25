import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { i18n } from '@/app/i18n';
import { ActionsMenu } from '@/modules/agentic-ai/AgenticAiParts';

function open() {
  render(
    <I18nextProvider i18n={i18n}>
      <div data-testid="scroller">
        <ActionsMenu label="Row actions" items={[{ id: 'a', label: 'Open', onSelect: vi.fn() }]} />
      </div>
    </I18nextProvider>,
  );
  return userEvent.setup();
}

describe('row menu', () => {
  it('is placed against the window, not inside the box that scrolls', async () => {
    const user = open();
    await user.click(screen.getByRole('button', { name: 'Row actions' }));
    expect(screen.getByRole('menu')).toHaveClass('fixed');
    expect(screen.getByRole('menuitem', { name: 'Open' })).toHaveFocus();
  });

  it('closes when anything around it scrolls, and gives the focus back', async () => {
    const user = open();
    const trigger = screen.getByRole('button', { name: 'Row actions' });
    await user.click(trigger);
    fireEvent.scroll(screen.getByTestId('scroller'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes when the window changes size', async () => {
    const user = open();
    await user.click(screen.getByRole('button', { name: 'Row actions' }));
    fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
