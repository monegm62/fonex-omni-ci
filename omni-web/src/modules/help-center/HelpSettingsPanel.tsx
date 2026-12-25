import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { cardClass, errorText, helpApi, inputClass, primaryClass, type HelpCenterSettings } from './helpApi';

export function HelpSettingsPanel() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<HelpCenterSettings | null>(null);
  const [ai, setAi] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    helpApi.settings().then((res) => setSettings(res.help_center)).catch((e: unknown) => setError(errorText(e)));
    // omni-ai may be away: the public page's settings still work.
    helpApi.aiSwitch().then((res) => setAi(res.enabled)).catch(() => setAi(null));
  }, []);

  if (!settings) return <p className="text-[13px] text-[#6B7280]">{error ?? t('common.loading')}</p>;

  async function save(): Promise<void> {
    setError(null);
    setSaved(false);
    try {
      const { enabled, slug, title } = settings!;
      setSettings((await helpApi.saveSettings({ enabled, slug, title })).help_center);
      setSaved(true);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function switchAi(enabled: boolean): Promise<void> {
    setError(null);
    try {
      setAi((await helpApi.aiSwitch(enabled)).enabled);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className={cardClass}>
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}
      <div className="flex items-center gap-2 text-[13px]">
        <label className="flex items-center gap-2">
          <input type="checkbox" data-testid="help-public-switch" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })} />
          {t('helpCenter.publicPage')}
        </label>
        <InfoTip text={t('helpCenter.publicPageInfo')} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span dir="ltr" className="text-[13px] text-[#6B7280]">{`${window.location.origin}/help/`}</span>
        <input className={inputClass} dir="ltr" maxLength={40} value={settings.slug ?? ''} aria-label={t('helpCenter.fields.address')} onChange={(e) => setSettings({ ...settings, slug: e.target.value })} />
        <input className={inputClass} maxLength={120} value={settings.title ?? ''} placeholder={t('helpCenter.fields.title')} aria-label={t('helpCenter.fields.title')} onChange={(e) => setSettings({ ...settings, title: e.target.value })} />
        <button type="button" className={primaryClass} onClick={() => void save()}>{t('common.save')}</button>
        {saved && settings.public_path && (
          <a className="text-[13px] underline" href={settings.public_path} target="_blank" rel="noreferrer">{settings.public_path}</a>
        )}
      </div>
      {ai !== null && (
        <div className="flex items-center gap-2 text-[13px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="help-ai-switch" checked={ai} onChange={(e) => void switchAi(e.target.checked)} />
            {t('helpCenter.aiSwitch')}
          </label>
          <InfoTip text={t('helpCenter.aiSwitchInfo')} />
        </div>
      )}
    </div>
  );
}
