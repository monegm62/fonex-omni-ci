import { useState, type Dispatch, type SetStateAction } from 'react';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationFlow } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import type { SaveDraft } from './FlowDetailsView';
import { newId } from './automationFormat';
import { DialogShell, inputClass, labelClass } from './automationUi';

export interface TranslationRow {
  id: number;
  key: string;
  text: string;
}
/** Edited languages only; `base` is what the user started from. */
export type TranslationDrafts = Record<string, { base: Record<string, string>; rows: TranslationRow[] }>;

/** The user's changes (base → mine) on top of theirs; null when both changed the same key. */
function merge(base: Record<string, string>, mine: Record<string, string>, theirs: Record<string, string>) {
  const merged = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (mine[key] === base[key]) continue;
    if (theirs[key] !== base[key] && theirs[key] !== mine[key]) return null;
    if (key in mine) merged[key] = mine[key];
    else delete merged[key];
  }
  return merged;
}

const toRows = (entries: Record<string, string> = {}): TranslationRow[] =>
  Object.entries(entries).map(([key, text]) => ({ id: newId(), key, text }));

export function FlowTranslations({
  flow,
  canEdit,
  drafts,
  setDrafts,
  saveDraft,
  saving,
  setSaving,
}: {
  flow: AutomationFlow;
  canEdit: boolean;
  drafts: TranslationDrafts;
  setDrafts: Dispatch<SetStateAction<TranslationDrafts>>;
  saveDraft: SaveDraft;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const { t } = useTranslation();
  const saved = flow.draft_translations ?? {};
  const languages = [...new Set([...Object.keys(saved), ...Object.keys(drafts)])];
  const [picked, setPicked] = useState('');
  const selected = languages.includes(picked) ? picked : (languages[0] ?? '');
  // Rows of an unedited language keep their ids until the saved draft changes.
  const [base, setBase] = useState({ source: saved[selected], language: selected, rows: toRows(saved[selected]) });
  if (base.source !== saved[selected] || base.language !== selected) {
    setBase({ source: saved[selected], language: selected, rows: toRows(saved[selected]) });
  }
  const rows = drafts[selected]?.rows ?? base.rows;
  const setRows = (next: TranslationRow[]) => {
    setError('');
    setDrafts((prev) => ({
      ...prev,
      [selected]: { base: prev[selected]?.base ?? base.source ?? {}, rows: next },
    }));
  };
  const patchRow = (id: number, patch: Partial<TranslationRow>) =>
    setRows(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const [dialogOpen, setDialogOpen] = useState(false);
  const [newLanguage, setNewLanguage] = useState('');
  const [languageError, setLanguageError] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);

  function addLanguage() {
    const language = newLanguage.trim();
    if (language === '') return setLanguageError(t('automation.languageRequired'));
    if (languages.includes(language)) return setLanguageError(t('automation.languageExists'));
    setDrafts((prev) => ({ ...prev, [language]: { base: {}, rows: [] } }));
    setPicked(language);
    setDialogOpen(false);
    setNewLanguage('');
    setLanguageError('');
  }

  async function save() {
    setConflict(false);
    const next = { ...saved };
    for (const [language, { base: from, rows: edited }] of Object.entries(drafts)) {
      const kept = edited.filter((r) => r.key.trim() !== '' || r.text !== '');
      const keys = kept.map((r) => r.key.trim());
      const problem = keys.includes('')
        ? 'automation.keyRequired'
        : new Set(keys).size !== keys.length
          ? 'automation.keyExists'
          : '';
      if (problem) {
        setPicked(language);
        setError(t(problem));
        return;
      }
      const mine = Object.fromEntries(kept.map((r) => [r.key.trim(), r.text]));
      const merged = merge(from, mine, saved[language] ?? {});
      if (!merged) {
        setPicked(language);
        setConflict(true);
        setError(t('automation.sameTextConflict'));
        return;
      }
      next[language] = merged;
    }
    setError('');
    setSaving(true);
    const result = await saveDraft({ draft_translations: next });
    setSaving(false);
    if (result === 'saved') {
      setDrafts({});
      useUiStore.getState().pushToast({ type: 'success', title: t('automation.translationsSaved') });
    } else {
      setError(t(result === 'conflict' ? 'automation.draftConflict' : 'automation.saveTranslationsError'));
    }
  }

  const addButton = canEdit ? (
    <OmniButton onClick={() => setDialogOpen(true)}>
      <Plus size={16} /> {t('automation.createNewTranslation')}
    </OmniButton>
  ) : undefined;

  return (
    <div>
      <fieldset disabled={saving} className="contents">
      {languages.length === 0 ? (
        <OmniEmptyState title={t('automation.noTranslations')} action={addButton} />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {languages.map((language) => (
                <OmniButton
                  key={language}
                  variant={language === selected ? 'primary' : 'secondary'}
                  aria-pressed={language === selected}
                  onClick={() => setPicked(language)}
                >
                  {language}
                </OmniButton>
              ))}
            </div>
            {addButton}
          </div>
          <div className="flex flex-col gap-3">
            {rows.map((row) => (
              <div key={row.id} className="flex items-end gap-2">
                <div className="flex-1">
                  <label htmlFor={`translation-key-${row.id}`} className={labelClass}>
                    {t('automation.key')}
                  </label>
                  <input
                    id={`translation-key-${row.id}`}
                    className={inputClass}
                    readOnly={!canEdit}
                    value={row.key}
                    onChange={(e) => patchRow(row.id, { key: e.target.value })}
                  />
                </div>
                <div className="flex-[2]">
                  <label htmlFor={`translation-text-${row.id}`} className={labelClass}>
                    {t('automation.translationText')}
                  </label>
                  <input
                    id={`translation-text-${row.id}`}
                    dir="auto"
                    className={inputClass}
                    readOnly={!canEdit}
                    value={row.text}
                    onChange={(e) => patchRow(row.id, { text: e.target.value })}
                  />
                </div>
                {canEdit && (
                  <OmniButton
                    variant="ghost"
                    aria-label={`${t('automation.delete')} ${row.key}`}
                    onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
                  >
                    {t('automation.delete')}
                  </OmniButton>
                )}
              </div>
            ))}
            <FieldError id={'FlowTranslations-error'} message={error} />
            {conflict && (
              <OmniButton
                variant="secondary"
                className="self-start"
                onClick={() => {
                  setDrafts({});
                  setConflict(false);
                  setError('');
                }}
              >
                {t('automation.reload')}
              </OmniButton>
            )}
            {canEdit && (
              <div className="flex justify-between gap-2">
                <OmniButton
                  variant="secondary"
                  onClick={() => setRows([...rows, { id: newId(), key: '', text: '' }])}
                >
                  <Plus size={16} /> {t('automation.addTranslation')}
                </OmniButton>
                <OmniButton disabled={Object.keys(drafts).length === 0} onClick={() => void save()}>
                  {t('automation.save')}
                </OmniButton>
              </div>
            )}
          </div>
        </>
      )}
      </fieldset>

      <DialogShell
        open={dialogOpen}
        title={t('automation.createNewTranslation')}
        onClose={() => setDialogOpen(false)}
      >
        <form
          noValidate
          className="mt-4 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void addLanguage();
          }}
        >
          <div>
            <label htmlFor="translation-language" className={labelClass}>
              {t('automation.language')}
            </label>
            <input
              id="translation-language"
              aria-describedby={languageError ? 'FlowTranslations-language-error' : undefined}
              className={inputClass}
              value={newLanguage}
              onChange={(e) => setNewLanguage(e.target.value)}
            />
            <FieldError id={'FlowTranslations-language-error'} message={languageError} />
          </div>
          <div className="flex justify-end gap-2">
            <OmniButton variant="secondary" onClick={() => setDialogOpen(false)}>
              {t('automation.cancel')}
            </OmniButton>
            <OmniButton type="submit">{t('automation.addLanguage')}</OmniButton>
          </div>
        </form>
      </DialogShell>
    </div>
  );
}
