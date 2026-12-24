import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getAiApi,
  type AiTranscriptionSettings,
  type TranscriptionEngineKind,
} from '@/app/aiApi';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FIELD_CLASS, LABEL_CLASS } from '@/modules/agentic-ai/AgenticAiParts';
import { useUiStore } from '@/stores/ui.store';

const ENGINES: TranscriptionEngineKind[] = ['local', 'midad', 'openai'];

const INPUT_CLASS = `${FIELD_CLASS} h-10 border-[var(--omni-border-input)]`;

export function TranscriptionSettingsCard() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const engineId = useId();
  const maxSecId = useId();
  const modelId = useId();
  const apiKeyId = useId();
  const capId = useId();

  const [loaded, setLoaded] = useState<AiTranscriptionSettings | null>(null);
  const [engine, setEngine] = useState<TranscriptionEngineKind>('local');
  const [maxNoteSeconds, setMaxNoteSeconds] = useState('300');
  const [cloudModel, setCloudModel] = useState('gpt-4o-transcribe');
  const [cloudApiKey, setCloudApiKey] = useState('');
  const [monthlyCap, setMonthlyCap] = useState('300');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    getAiApi()
      .getTranscriptionSettings(controller.signal)
      .then((res) => {
        setLoaded(res);
        setEngine(res.engine);
        setMaxNoteSeconds(String(res.max_note_seconds));
        setCloudModel(res.cloud_model);
        setMonthlyCap(String(res.monthly_cloud_minutes_cap));
      })
      .catch(() => {
        // Keep defaults if omni-ai is unavailable.
      });
    return () => controller.abort();
  }, []);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const maxSec = Math.max(10, Math.min(1800, Number(maxNoteSeconds) || 300));
    const cap = Math.max(0, Math.min(1_000_000, Number(monthlyCap) || 0));
    setSaving(true);
    try {
      const saved = await getAiApi().updateTranscriptionSettings({
        engine,
        cloud_model: cloudModel.trim() || 'gpt-4o-transcribe',
        cloud_api_key: cloudApiKey.trim() || undefined,
        max_note_seconds: maxSec,
        monthly_cloud_minutes_cap: cap,
      });
      setLoaded(saved);
      setEngine(saved.engine);
      setCloudApiKey('');
      pushToast({ type: 'success', title: t('accountSettings.transcription.savedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <OmniCard className="mt-5" data-testid="transcription-settings-card">
      <div className="flex items-center gap-1.5 mb-4">
        <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
          {t('accountSettings.transcription.title')}
        </h2>
        <InfoTip
          text={t('accountSettings.transcription.info')}
          testId="transcription-settings-info"
        />
      </div>

      <form noValidate className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center gap-1.5 mb-1.5">
              <label htmlFor={engineId} className={`${LABEL_CLASS} mb-0`}>
                {t('accountSettings.transcription.engine')}
              </label>
              <InfoTip
                text={t('accountSettings.transcription.engineInfo')}
                testId="transcription-engine-info"
              />
            </div>
            <select
              id={engineId}
              data-testid="transcription-engine-select"
              value={engine}
              onChange={(e) => setEngine(e.target.value as TranscriptionEngineKind)}
              className={INPUT_CLASS}
            >
              {ENGINES.map((opt) => (
                <option key={opt} value={opt}>
                  {t(`accountSettings.transcription.engines.${opt}`)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex items-center gap-1.5 mb-1.5">
              <label htmlFor={maxSecId} className={`${LABEL_CLASS} mb-0`}>
                {t('accountSettings.transcription.maxSeconds')}
              </label>
              <InfoTip
                text={t('accountSettings.transcription.maxSecondsInfo')}
                testId="transcription-max-seconds-info"
              />
            </div>
            <input
              id={maxSecId}
              data-testid="transcription-max-seconds"
              type="number"
              min={10}
              max={1800}
              value={maxNoteSeconds}
              onChange={(e) => setMaxNoteSeconds(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        {engine === 'openai' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor={modelId} className={LABEL_CLASS}>
                {t('accountSettings.transcription.cloudModel')}
              </label>
              <input
                id={modelId}
                data-testid="transcription-cloud-model"
                type="text"
                dir="ltr"
                value={cloudModel}
                onChange={(e) => setCloudModel(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <label htmlFor={apiKeyId} className={`${LABEL_CLASS} mb-0`}>
                  {t('accountSettings.transcription.cloudApiKey')}
                </label>
                <InfoTip text={t('accountSettings.llm.keyInfo')} />
              </div>
              <input
                id={apiKeyId}
                data-testid="transcription-cloud-key"
                type="password"
                autoComplete="new-password"
                dir="ltr"
                placeholder={
                  loaded?.cloud_api_key.configured
                    ? `••••${loaded.cloud_api_key.last4 ?? ''}`
                    : ''
                }
                value={cloudApiKey}
                onChange={(e) => setCloudApiKey(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <label htmlFor={capId} className={`${LABEL_CLASS} mb-0`}>
                  {t('accountSettings.transcription.monthlyMinutesCap')}
                </label>
                <InfoTip text={t('accountSettings.llm.capInfo')} />
              </div>
              <input
                id={capId}
                data-testid="transcription-monthly-cap"
                type="number"
                min={0}
                max={1_000_000}
                value={monthlyCap}
                onChange={(e) => setMonthlyCap(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <OmniButton
            type="submit"
            disabled={saving}
            data-testid="save-transcription-settings-btn"
          >
            {t('app.save')}
          </OmniButton>
        </div>
      </form>
    </OmniCard>
  );
}
