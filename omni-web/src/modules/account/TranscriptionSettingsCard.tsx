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

const ENGINES: TranscriptionEngineKind[] = ['cohere_nano', 'local', 'midad', 'openai'];

const INPUT_CLASS = `${FIELD_CLASS} h-10 border-[var(--omni-border-input)]`;

export function TranscriptionSettingsCard() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const engineId = useId();
  const maxSecId = useId();
  const baseUrlId = useId();
  const modelId = useId();
  const apiKeyId = useId();
  const capId = useId();

  const [loaded, setLoaded] = useState<AiTranscriptionSettings | null>(null);
  const [engine, setEngine] = useState<TranscriptionEngineKind>('cohere_nano');
  const [maxNoteSeconds, setMaxNoteSeconds] = useState('300');
  const [cloudBaseUrl, setCloudBaseUrl] = useState('');
  const [cloudModel, setCloudModel] = useState('gpt-4o-transcribe');
  const [cloudApiKey, setCloudApiKey] = useState('');
  const [monthlyCap, setMonthlyCap] = useState('300');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getAiApi()
      .getTranscriptionSettings(controller.signal)
      .then((res) => {
        setLoaded(res);
        setEngine(res.engine);
        setMaxNoteSeconds(String(res.max_note_seconds));
        setCloudBaseUrl(res.cloud_base_url ?? '');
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
    setTestResult(null);
    try {
      const saved = await getAiApi().updateTranscriptionSettings({
        engine,
        cloud_model: cloudModel.trim() || 'gpt-4o-transcribe',
        cloud_base_url: cloudBaseUrl.trim() || null,
        cloud_api_key: cloudApiKey.trim() || undefined,
        max_note_seconds: maxSec,
        monthly_cloud_minutes_cap: cap,
      });
      setLoaded(saved);
      setEngine(saved.engine);
      setCloudBaseUrl(saved.cloud_base_url ?? '');
      setCloudApiKey('');
      pushToast({ type: 'success', title: t('accountSettings.transcription.savedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(): Promise<void> {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await getAiApi().testTranscriptionServer({
        cloud_model: cloudModel.trim() || 'gpt-4o-transcribe',
        cloud_base_url: cloudBaseUrl.trim() || null,
        cloud_api_key: cloudApiKey.trim() || undefined,
      });
      if (res.ok) {
        setTestResult({
          ok: true,
          message: res.text
            ? t('accountSettings.transcription.testSuccessWithText', { text: res.text })
            : t('accountSettings.transcription.testSuccess'),
        });
      } else {
        setTestResult({
          ok: false,
          message: res.error || t('accountSettings.transcription.testFailed'),
        });
      }
    } catch {
      setTestResult({
        ok: false,
        message: t('accountSettings.transcription.testFailed'),
      });
    } finally {
      setTesting(false);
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
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center gap-1.5 mb-1.5">
                  <label htmlFor={baseUrlId} className={`${LABEL_CLASS} mb-0`}>
                    {t('accountSettings.transcription.cloudBaseUrl')}
                  </label>
                  <InfoTip
                    text={t('accountSettings.transcription.cloudBaseUrlInfo')}
                    testId="transcription-base-url-info"
                  />
                </div>
                <input
                  id={baseUrlId}
                  data-testid="transcription-cloud-base-url"
                  type="url"
                  dir="ltr"
                  placeholder="https://api.openai.com/v1"
                  value={cloudBaseUrl}
                  onChange={(e) => setCloudBaseUrl(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>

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
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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

            {testResult && (
              <div
                data-testid="transcription-test-result"
                className={`rounded-md px-3 py-2 text-xs ${
                  testResult.ok
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/10 text-red-700 dark:text-red-300'
                }`}
              >
                {testResult.message}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          {engine === 'openai' && (
            <OmniButton
              type="button"
              variant="secondary"
              disabled={testing || saving}
              onClick={() => void handleTest()}
              data-testid="test-transcription-server-btn"
            >
              {testing
                ? t('accountSettings.transcription.testing')
                : t('accountSettings.transcription.testButton')}
            </OmniButton>
          )}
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
