import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { templateRefusal } from '@/modules/inbox/marketingRefusal';
import { WhatsappTemplateModal } from '@/modules/inbox/WhatsappTemplateModal';
import { useAuthStore } from '@/stores/auth.store';

const template = (name: string, category: string) =>
  ({ name, category, language: 'en', body_text: 'Hello', variable_count: 0 }) as never;

describe('a marketing template to one person', () => {
  beforeEach(async () => {
    await setAppLocale('en');
    vi.spyOn(useAuthStore.getState().api, 'listChannelTemplates').mockResolvedValue({
      templates: [template('order_update', 'UTILITY'), template('offer', 'MARKETING')],
    });
  });

  it('asks how the person agreed and sends the answer with a marketing template only', async () => {
    const user = userEvent.setup();
    const onSubmitInThread = vi.fn();
    render(
      <WhatsappTemplateModal
        mode="in-thread"
        channelId={1}
        onClose={vi.fn()}
        onSubmitInThread={onSubmitInThread}
        onSubmitOutbound={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByTestId('template-select')).toHaveValue('order_update'));
    expect(screen.queryByLabelText('Consent source')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByTestId('template-select'), 'offer');
    await user.type(screen.getByLabelText('Consent source'), ' Shop form ');
    await user.click(screen.getByTestId('btn-send-whatsapp-template'));
    expect(onSubmitInThread).toHaveBeenLastCalledWith(
      expect.objectContaining({ template_name: 'offer', consent_source: 'Shop form' })
    );

    await user.selectOptions(screen.getByTestId('template-select'), 'order_update');
    await user.click(screen.getByTestId('btn-send-whatsapp-template'));
    expect(onSubmitInThread.mock.lastCall?.[0]).not.toHaveProperty('consent_source');
  });

  it('says why a template was refused', () => {
    const refused = (error: string) => new ApiError(422, 'server text', { error });

    expect(templateRefusal(refused('no_consent'), i18n.t)).toBe('No recorded consent');
    expect(templateRefusal(refused('frequency_cap'), i18n.t)).toBe('Already reached the message limit');
    expect(templateRefusal(refused('something_else'), i18n.t)).toBe('server text');
    expect(templateRefusal('odd', i18n.t)).toBe('');
  });
});
