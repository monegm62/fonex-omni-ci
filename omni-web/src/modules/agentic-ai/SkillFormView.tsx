import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AlertCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiSkill, type AiSkillInput } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import {
  ConfirmDialog,
  FIELD_CLASS,
  FieldError,
  InfoTip,
  LABEL_CLASS,
  LINK_BUTTON_SECONDARY,
} from './AgenticAiParts';
import { issueKey, LIMITS, routeId, type IssueKeys } from './format';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

type SkillField = keyof AiSkillInput;
type SkillErrors = Partial<Record<SkillField, string>>;

const EMPTY_SKILL: AiSkillInput = { name: '', description: '', instructions: '' };

const SKILL_FIELDS: readonly SkillField[] = ['name', 'description', 'instructions'];

/** The form's own words for a server 422 on a field (same as its checks before saving). */
const ISSUE_KEYS: Record<SkillField, IssueKeys> = {
  name: {
    required: 'agenticAi.skills.form.errors.nameRequired',
    tooLong: 'agenticAi.skills.form.errors.nameTooLong',
  },
  description: { tooLong: 'agenticAi.skills.form.errors.descriptionTooLong' },
  instructions: {
    required: 'agenticAi.skills.form.errors.instructionsRequired',
    tooLong: 'agenticAi.skills.form.errors.instructionsTooLong',
  },
};

function toForm(skill: AiSkill): AiSkillInput {
  return { name: skill.name, description: skill.description ?? '', instructions: skill.instructions };
}

/** `/agentic-ai/skills/new` and `/agentic-ai/skills/:id`: create or update one skill. */
export function SkillFormView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const isNew = params.id === undefined;
  const skillId = isNew ? null : routeId(params.id);
  /** `/agentic-ai/skills/abc`: nothing to load, the page says "not found". */
  const invalidId = !isNew && skillId === null;
  const pushToast = useUiStore((s) => s.pushToast);

  const nameId = useId();
  const descriptionId = useId();
  const instructionsId = useId();
  const instructionsCountId = useId();
  const refs = {
    name: useRef<HTMLInputElement | null>(null),
    description: useRef<HTMLTextAreaElement | null>(null),
    instructions: useRef<HTMLTextAreaElement | null>(null),
  };

  const [form, setForm] = useState<AiSkillInput>(EMPTY_SKILL);
  const [baseline, setBaseline] = useState<string>(JSON.stringify(EMPTY_SKILL));
  const [savedName, setSavedName] = useState('');
  const [loading, setLoading] = useState(skillId !== null);
  const [loadState, setLoadState] = useState<'ok' | 'notFound' | 'failed'>('ok');
  const [reloadKey, setReloadKey] = useState(0);
  const [errors, setErrors] = useState<SkillErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = !loading && JSON.stringify(form) !== baseline;
  const blocker = useUnsavedChangesGuard(dirty && !saving);

  useEffect(() => {
    if (skillId === null) return undefined;
    let cancelled = false;
    async function load(id: number): Promise<void> {
      setLoading(true);
      setLoadState('ok');
      try {
        const skill = await getAiApi().getSkill(id);
        if (cancelled) return;
        const initial = toForm(skill);
        setForm(initial);
        setBaseline(JSON.stringify(initial));
        setSavedName(skill.name);
      } catch (err) {
        if (!cancelled) setLoadState(err instanceof AiApiError && err.status === 404 ? 'notFound' : 'failed');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load(skillId);
    return () => {
      cancelled = true;
    };
  }, [skillId, reloadKey]);

  function validate(next: AiSkillInput): SkillErrors {
    const found: SkillErrors = {};
    if (!next.name.trim()) found.name = t('agenticAi.skills.form.errors.nameRequired');
    else if (next.name.trim().length > LIMITS.name) found.name = t('agenticAi.skills.form.errors.nameTooLong');
    if (next.description.trim().length > LIMITS.description) {
      found.description = t('agenticAi.skills.form.errors.descriptionTooLong');
    }
    if (!next.instructions.trim()) found.instructions = t('agenticAi.skills.form.errors.instructionsRequired');
    else if (next.instructions.length > LIMITS.instructions) {
      found.instructions = t('agenticAi.skills.form.errors.instructionsTooLong');
    }
    return found;
  }

  function setField(field: SkillField, value: string): void {
    const next = { ...form, [field]: value };
    setForm(next);
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: validate(next)[field] }));
  }

  function revalidate(field: SkillField): void {
    setErrors((prev) => ({ ...prev, [field]: validate(form)[field] }));
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    setFormError(null);
    const firstInvalid = SKILL_FIELDS.find((f) => found[f]);
    if (firstInvalid) {
      refs[firstInvalid].current?.focus();
      return;
    }
    const payload: AiSkillInput = {
      name: form.name.trim(),
      description: form.description.trim(),
      instructions: form.instructions,
    };
    setSaving(true);
    try {
      if (skillId === null) {
        const created = await getAiApi().createSkill(payload);
        pushToast({ type: 'success', title: t('agenticAi.skills.created') });
        // Not dirty while saving, so the unsaved-changes guard lets this through.
        void navigate(`/agentic-ai/skills/${created.id}`, { replace: true });
        return;
      }
      const updated = await getAiApi().updateSkill(skillId, payload);
      const saved = toForm(updated);
      setForm(saved);
      setBaseline(JSON.stringify(saved));
      setSavedName(updated.name);
      pushToast({ type: 'success', title: t('agenticAi.skills.updated') });
    } catch (err) {
      if (err instanceof AiApiError && err.fieldIssues.length > 0) {
        const next: SkillErrors = {};
        for (const issue of err.fieldIssues) {
          const field = SKILL_FIELDS.find((f) => f === issue.field);
          if (field) {
            const key = issueKey(ISSUE_KEYS[field], issue.type);
            next[field] = key ? t(key) : issue.message;
          }
        }
        if (Object.keys(next).length > 0) {
          setErrors(next);
          const firstInvalid = SKILL_FIELDS.find((f) => next[f]);
          if (firstInvalid) refs[firstInvalid].current?.focus();
          return;
        }
      }
      // A server sentence is shown as sent; a browser error (no connection) is not.
      setFormError(err instanceof AiApiError && err.message ? err.message : t('agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const breadcrumbs = [
    { label: t('agenticAi.skills.title'), to: '/agentic-ai/skills' },
    { label: isNew ? t('agenticAi.skills.form.createTitle') : savedName || '…' },
  ];

  if (loading && !invalidId) {
    return (
      <div className="space-y-4">
        <OmniBreadcrumbCard items={breadcrumbs} />
        <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      </div>
    );
  }

  if (invalidId || loadState !== 'ok') {
    const missing = invalidId || loadState === 'notFound';
    return (
      <div className="space-y-4">
        <OmniBreadcrumbCard items={breadcrumbs} />
        <OmniCard data-testid="skill-load-failed">
          <OmniEmptyState
            title={missing ? t('agenticAi.skills.notFound') : t('agenticAi.common.loadFailed')}
            action={
              missing ? (
                <Link to="/agentic-ai/skills" className={LINK_BUTTON_SECONDARY}>
                  {t('agenticAi.skills.backToList')}
                </Link>
              ) : (
                <OmniButton variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
                  {t('agenticAi.common.retry')}
                </OmniButton>
              )
            }
          />
        </OmniCard>
      </div>
    );
  }

  const inputBorder = (field: SkillField): string =>
    errors[field] ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]';

  return (
    <div data-testid="skill-form-view" className="space-y-4">
      <OmniBreadcrumbCard items={breadcrumbs} badge={<InfoTip text={t('agenticAi.skills.form.headerInfo')} />} />

      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="skill-form">
        {formError && (
          <div
            role="alert"
            data-testid="skill-form-error"
            className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        <OmniCard className="space-y-5">
          <div>
            <label htmlFor={nameId} className={LABEL_CLASS}>
              {t('agenticAi.skills.form.name')} <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
            </label>
            <input
              ref={refs.name}
              id={nameId}
              type="text"
              value={form.name}
              required
              aria-required="true"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? `${nameId}-error` : undefined}
              placeholder={t('agenticAi.skills.form.namePlaceholder')}
              data-testid="skill-name"
              dir="auto"
              onChange={(e) => setField('name', e.target.value)}
              onBlur={() => revalidate('name')}
              className={`${FIELD_CLASS} h-11 ${inputBorder('name')}`}
            />
            <FieldError id={`${nameId}-error`} message={errors.name} testId="skill-name-error" />
          </div>

          <div>
            <label htmlFor={descriptionId} className={LABEL_CLASS}>
              {t('agenticAi.skills.form.description')}
            </label>
            <textarea
              ref={refs.description}
              id={descriptionId}
              rows={3}
              value={form.description}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={errors.description ? `${descriptionId}-error` : undefined}
              placeholder={t('agenticAi.skills.form.descriptionPlaceholder')}
              data-testid="skill-description"
              dir="auto"
              onChange={(e) => setField('description', e.target.value)}
              onBlur={() => revalidate('description')}
              className={`${FIELD_CLASS} py-2.5 ${inputBorder('description')}`}
            />
            <FieldError id={`${descriptionId}-error`} message={errors.description} />
          </div>

          <div>
            <div className="flex items-center gap-1.5 mb-1.5">
              <label htmlFor={instructionsId} className="text-[13px] font-medium text-[var(--omni-text-primary)]">
                {t('agenticAi.skills.form.instructions')}{' '}
                <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
              </label>
              <InfoTip text={t('agenticAi.skills.form.instructionsInfo')} />
            </div>
            <textarea
              ref={refs.instructions}
              id={instructionsId}
              rows={10}
              value={form.instructions}
              required
              aria-required="true"
              aria-invalid={Boolean(errors.instructions)}
              aria-describedby={[instructionsCountId, errors.instructions && `${instructionsId}-error`]
                .filter(Boolean)
                .join(' ')}
              placeholder={t('agenticAi.skills.form.instructionsPlaceholder')}
              data-testid="skill-instructions"
              dir="auto"
              spellCheck={false}
              onChange={(e) => setField('instructions', e.target.value)}
              onBlur={() => revalidate('instructions')}
              className={`${FIELD_CLASS} py-3 font-mono text-[13px] leading-relaxed ${inputBorder('instructions')}`}
            />
            <div className="flex items-start justify-between gap-3">
              <FieldError id={`${instructionsId}-error`} message={errors.instructions} testId="skill-instructions-error" />
              <p id={instructionsCountId} className="ms-auto mt-1 text-[12px] text-[var(--omni-text-secondary)] tabular-nums">
                {t('agenticAi.common.charCount', {
                  used: form.instructions.length.toLocaleString(),
                  max: LIMITS.instructions.toLocaleString(),
                })}
              </p>
            </div>
          </div>
        </OmniCard>

        <div className="flex items-center gap-2.5">
          <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined} data-testid="skill-save">
            {saving
              ? t('agenticAi.common.saving')
              : isNew
                ? t('agenticAi.skills.form.create')
                : t('agenticAi.skills.form.update')}
          </OmniButton>
          <OmniButton variant="secondary" onClick={() => void navigate('/agentic-ai/skills')}>
            {t('common.cancel')}
          </OmniButton>
        </div>
      </form>

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="skill-discard-dialog"
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
