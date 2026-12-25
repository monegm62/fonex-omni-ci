import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import * as aiApiMod from '@/app/aiApi';
import { TranscriptionSettingsCard } from '@/modules/account/TranscriptionSettingsCard';

function renderCard(lng = 'en') {
  void i18n.changeLanguage(lng);
  return render(
    <I18nextProvider i18n={i18n}>
      <TranscriptionSettingsCard />
    </I18nextProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  void i18n.changeLanguage('en');
});

describe('TranscriptionSettingsCard (V2b)', () => {
  it('lists local, midad, and openai while keeping local default and saving midad', async () => {
    const getTranscriptionSettings = vi.fn().mockResolvedValue({
      engine: 'local',
      cloud_model: 'gpt-4o-transcribe',
      cloud_api_key: { configured: false, last4: null },
      max_note_seconds: 300,
      monthly_cloud_minutes_cap: 300,
      cloud_minutes_this_month: 0,
      local_engine_installed: true,
      midad_engine_installed: true,
    });
    const updateTranscriptionSettings = vi.fn().mockResolvedValue({
      engine: 'midad',
      cloud_model: 'gpt-4o-transcribe',
      cloud_api_key: { configured: false, last4: null },
      max_note_seconds: 300,
      monthly_cloud_minutes_cap: 300,
      cloud_minutes_this_month: 0,
      local_engine_installed: true,
      midad_engine_installed: true,
    });
    vi.spyOn(aiApiMod, 'getAiApi').mockReturnValue({
      getTranscriptionSettings,
      updateTranscriptionSettings,
    } as never);

    renderCard('en');
    const select = screen.getByTestId('transcription-engine-select') as HTMLSelectElement;
    await waitFor(() => expect(getTranscriptionSettings).toHaveBeenCalled());
    expect(select.value).toBe('local');
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      'cohere_nano',
      'local',
      'midad',
      'openai',
    ]);
    expect(screen.queryByTestId('transcription-cloud-key')).not.toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'midad' } });
    fireEvent.click(screen.getByTestId('save-transcription-settings-btn'));
    await waitFor(() => {
      expect(updateTranscriptionSettings).toHaveBeenCalledWith(
        expect.objectContaining({ engine: 'midad', max_note_seconds: 300 })
      );
    });
  });

  it('shows CC-BY-4.0 credit in InfoTip and Arabic labels', async () => {
    vi.spyOn(aiApiMod, 'getAiApi').mockReturnValue({
      getTranscriptionSettings: vi.fn().mockResolvedValue({
        engine: 'midad',
        cloud_model: 'gpt-4o-transcribe',
        cloud_api_key: { configured: false, last4: null },
        max_note_seconds: 300,
        monthly_cloud_minutes_cap: 300,
        cloud_minutes_this_month: 0,
        local_engine_installed: true,
        midad_engine_installed: true,
      }),
      updateTranscriptionSettings: vi.fn(),
    } as never);

    renderCard('ar');
    const select = screen.getByTestId('transcription-engine-select') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('midad'));
    expect(select.options[2].text).toBe('مصري محلي (مداد)');
    fireEvent.click(screen.getByTestId('transcription-engine-info'));
    expect(screen.getByText(/CC-BY-4\.0/)).toBeInTheDocument();
  });
});
