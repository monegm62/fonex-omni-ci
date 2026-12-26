import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniPillTabs } from '@/design-system/OmniPillTabs';
import type { LanguageSettings } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { InfoTip } from '@/design-system/InfoTip';

const LOCALE_NAMES: Record<string, string> = {
  en: 'English',
  ar: 'Arabic (العربية)',
  fr: 'French (Français)',
  es: 'Spanish (Español)',
  de: 'German (Deutsch)',
  tr: 'Turkish (Türkçe)',
};

const REPLY_KEYS = ['welcome', 'out_of_hours', 'queue_wait', 'handover', 'resolved', 'bot_notice'] as const;

interface LanguageFormState {
  supported_locales: string[];
  default_locale: string;
  allow_user_language_choice: boolean;
  auto_reply_texts: Record<string, Record<string, string>>;
  available_locales: string[];
}

export function LanguageSettingsView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [activeEditorLang, setActiveEditorLang] = useState('en');
  const [addLocalePick, setAddLocalePick] = useState('');

  const [snapshot, setSnapshot] = useState<LanguageSettings | null>(null);
  const [form, setForm] = useState<LanguageFormState>({
    supported_locales: ['en', 'ar'],
    default_locale: 'en',
    allow_user_language_choice: true,
    auto_reply_texts: {},
    available_locales: ['en', 'ar', 'fr', 'es', 'de', 'tr'],
  });

  const remainingLocales = form.available_locales.filter(
    (loc) => !form.supported_locales.includes(loc)
  );
  const editorTabs = form.supported_locales.map((loc) => ({
    id: loc,
    label: LOCALE_NAMES[loc] ?? loc.toUpperCase(),
  }));

  function hydrate(data: LanguageSettings): void {
    setSnapshot(JSON.parse(JSON.stringify(data)) as LanguageSettings);
    const supported = [...data.supported_locales];
    setForm({
      supported_locales: supported,
      default_locale: data.default_locale,
      allow_user_language_choice: data.allow_user_language_choice,
      auto_reply_texts: JSON.parse(JSON.stringify(data.auto_reply_texts)) as Record<
        string,
        Record<string, string>
      >,
      available_locales: [...(data.available_locales ?? ['en', 'ar', 'fr', 'es', 'de', 'tr'])],
    });
    setActiveEditorLang((curr) => (supported.includes(curr) ? curr : (supported[0] ?? 'en')));
    setDirty(false);
  }

  useEffect(() => {
    let cancelled = false;
    async function loadSettings(): Promise<void> {
      setLoading(true);
      try {
        const res = await useAuthStore.getState().api.getLanguageSettings();
        if (!cancelled) hydrate(res.language_settings);
      } catch {
        if (!cancelled) pushToast({ type: 'error', title: t('languageSettings.loadFailed') });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadSettings();
    return () => {
      cancelled = true;
    };
  }, [pushToast, t]);

  function addLocale(loc: string): void {
    if (!loc || form.supported_locales.includes(loc)) return;
    setForm((prev) => ({
      ...prev,
      supported_locales: [...prev.supported_locales, loc],
      auto_reply_texts: prev.auto_reply_texts[loc]
        ? prev.auto_reply_texts
        : {
            ...prev.auto_reply_texts,
            [loc]: { ...(prev.auto_reply_texts.en ?? {}) },
          },
    }));
    setAddLocalePick('');
    setDirty(true);
  }

  function removeLocale(loc: string): void {
    if (form.supported_locales.length <= 1) return;
    const nextSupported = form.supported_locales.filter((l) => l !== loc);
    setForm((prev) => ({
      ...prev,
      supported_locales: nextSupported,
      default_locale:
        prev.default_locale === loc ? (nextSupported[0] ?? 'en') : prev.default_locale,
    }));
    if (activeEditorLang === loc) {
      setActiveEditorLang(nextSupported[0] ?? 'en');
    }
    setDirty(true);
  }

  function setReplyText(locale: string, key: string, value: string): void {
    setForm((prev) => ({
      ...prev,
      auto_reply_texts: {
        ...prev.auto_reply_texts,
        [locale]: {
          ...(prev.auto_reply_texts[locale] ?? {}),
          [key]: value,
        },
      },
    }));
    setDirty(true);
  }

  function handleDiscard(): void {
    if (snapshot) hydrate(snapshot);
  }

  async function handleSave(): Promise<void> {
    setSaving(true);
    try {
      const res = await useAuthStore.getState().api.updateLanguageSettings({
        supported_locales: form.supported_locales,
        default_locale: form.default_locale,
        allow_user_language_choice: form.allow_user_language_choice,
        auto_reply_texts: form.auto_reply_texts,
      });
      hydrate(res.language_settings);
      pushToast({ type: 'success', title: t('languageSettings.savedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="language-settings-view">
      <OmniBreadcrumbCard items={[{ label: t('languageSettings.title') }]} />

      {!loading && (
        <OmniCard className="space-y-7">
          {/* Supported Languages matching [24] */}
          <div className="max-w-xl space-y-2.5">
            <h2 className="text-[16px] font-semibold text-[var(--omni-text-primary)]">
              {t('languageSettings.chooseListHeading')}
            </h2>
            <div className="flex items-center gap-1">
              <label htmlFor="language-settings-supported-languages-label" className="text-xs font-semibold text-[var(--omni-text-primary)]">
                {t('languageSettings.supportedLanguagesLabel')}
              </label>
              <InfoTip text={t('languageSettings.paidPlanHint')} />
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[var(--omni-border)] bg-white p-2.5">
              {form.supported_locales.map((loc) => (
                <span
                  key={loc}
                  data-testid={`supported-lang-chip-${loc}`}
                  className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#F1F5F9] px-2.5 py-1 text-xs font-medium text-[var(--omni-text-primary)]"
                >
                  <span>{LOCALE_NAMES[loc] ?? loc}</span>
                  {form.supported_locales.length > 1 && (
                    <button
                      type="button"
                      aria-label={t('languageSettings.removeLanguage')}
                      className="text-[var(--omni-text-secondary)] hover:text-[var(--omni-danger)] cursor-pointer"
                      onClick={() => removeLocale(loc)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </span>
              ))}

              {remainingLocales.length > 0 && (
                <select id="language-settings-supported-languages-label"
                  value={addLocalePick}
                  data-testid="add-language-select"
                  className="ms-auto text-xs text-[var(--omni-text-secondary)] bg-transparent focus:outline-none cursor-pointer"
                  onChange={(e) => addLocale(e.target.value)}
                >
                  <option value="">+ {t('languageSettings.addLanguage')}</option>
                  {remainingLocales.map((loc) => (
                    <option key={loc} value={loc}>
                      {LOCALE_NAMES[loc] ?? loc}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Allow user to choose preferred language checkbox matching [24] */}
          <div className="flex max-w-xl items-center gap-1">
            <label className="inline-flex items-start gap-3 cursor-pointer">
              <input
                checked={form.allow_user_language_choice}
                data-testid="allow-user-language-checkbox"
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-[var(--omni-primary)]"
                onChange={(e) => {
                  setForm((prev) => ({
                    ...prev,
                    allow_user_language_choice: e.target.checked,
                  }));
                  setDirty(true);
                }}
              />
              <span className="text-sm font-semibold text-[var(--omni-text-primary)]">
                {t('languageSettings.allowUserChoiceLabel')}
              </span>
            </label>
            <InfoTip text={t('languageSettings.allowUserChoiceHint')} />
          </div>

          {/* Default Language dropdown matching [24] */}
          <div className="max-w-md space-y-2">
            <h2 className="text-[16px] font-semibold text-[var(--omni-text-primary)]">
              {t('languageSettings.digitalAssistantHeading')}
            </h2>
            <label htmlFor="language-settings-default-language-label" className="block text-xs font-semibold text-[var(--omni-text-primary)]">
              {t('languageSettings.defaultLanguageLabel')}
            </label>
            <select id="language-settings-default-language-label"
              value={form.default_locale}
              data-testid="default-language-select"
              className="w-full h-11 px-3.5 rounded-[8px] border border-[var(--omni-border)] bg-white text-sm focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => {
                setForm((prev) => ({ ...prev, default_locale: e.target.value }));
                setDirty(true);
              }}
            >
              {form.supported_locales.map((loc) => (
                <option key={loc} value={loc}>
                  {LOCALE_NAMES[loc] ?? loc}
                </option>
              ))}
            </select>
          </div>

          {/* Language Editor for Auto-Replies */}
          <div className="pt-4 border-t border-[var(--omni-border)] space-y-4">
            <div>
              <h2 className="text-[16px] font-semibold text-[var(--omni-text-primary)]">
                {t('languageSettings.editorTitle')}
              </h2>
              <p className="text-xs text-[var(--omni-text-secondary)] mt-0.5">
                {t('languageSettings.editorSubtitle')}
              </p>
            </div>

            <OmniPillTabs
              value={activeEditorLang}
              tabs={editorTabs}
              onChange={setActiveEditorLang}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {REPLY_KEYS.map((rKey) => (
                <div key={rKey}>
                  <label htmlFor={`reply-${rKey}`} className="block text-xs font-semibold text-[var(--omni-text-primary)] mb-1">
                    {t(`languageSettings.replyKeys.${rKey}`)}
                  </label>
                  <textarea
                    id={`reply-${rKey}`}
                    data-testid={`reply-input-${activeEditorLang}-${rKey}`}
                    value={form.auto_reply_texts[activeEditorLang]?.[rKey] ?? ''}
                    rows={2}
                    dir={activeEditorLang === 'ar' ? 'rtl' : 'ltr'}
                    className="w-full p-2.5 rounded-[8px] border border-[var(--omni-border)] text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                    onChange={(e) => setReplyText(activeEditorLang, rKey, e.target.value)}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-[var(--omni-border)] flex items-center justify-end gap-3">
            <OmniButton variant="secondary" disabled={!dirty || saving} onClick={handleDiscard}>
              {t('app.discard')}
            </OmniButton>
            <OmniButton
              variant="primary"
              data-testid="language-settings-save"
              disabled={!dirty || saving}
              onClick={() => void handleSave()}
            >
              {t('app.save')}
            </OmniButton>
          </div>
        </OmniCard>
      )}
    </div>
  );
}
