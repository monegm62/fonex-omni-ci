import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Globe, LayoutGrid, MessageCircle, Phone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationCategory } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { FLOW_CHANNELS, writeErrorKey, type FlowChannel } from './automationFormat';
import { DialogShell, inputClass, labelClass } from './automationUi';

const CHANNEL_ICONS = { web_chat: Globe, facebook: MessageCircle, whatsapp: Phone, general: LayoutGrid };

function ChannelIcon({ type }: { type: FlowChannel }) {
  const Icon = CHANNEL_ICONS[type];
  return <Icon size={24} aria-hidden="true" />;
}

/**
 * Create flow: "Select Channel Type" tiles, then details (name / category
 * select-or-add / Version). Ends on the new flow's canvas.
 */
export function CreateFlowDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [channel, setChannel] = useState<FlowChannel | null>(null);
  const [categories, setCategories] = useState<AutomationCategory[]>([]);
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [version, setVersion] = useState('1.0');
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setChannel(null);
    setName('');
    setCategoryId('');
    setVersion('1.0');
    setAddingCategory(false);
    setNewCategoryName('');
    setErrors({});
    setServerError('');
    void useAuthStore
      .getState()
      .api.listAutomationCategories()
      .then(setCategories)
      .catch(() => setCategories([]));
  }, [open]);

  async function addCategory() {
    if (saving) return;
    if (newCategoryName.trim() === '') {
      setErrors((e) => ({ ...e, newCategory: t('automation.categoryRequired') }));
      return;
    }
    setSaving(true);
    try {
      const created = await useAuthStore.getState().api.createAutomationCategory(newCategoryName.trim());
      setCategories((prev) => [...prev, created]);
      setCategoryId(String(created.id));
      setAddingCategory(false);
      setNewCategoryName('');
      setErrors((e) => ({ ...e, category: '', newCategory: '' }));
    } catch (err) {
      setErrors((e) => ({ ...e, newCategory: t(writeErrorKey(err, 'automation.flowCategoryInvalid')) }));
    } finally {
      setSaving(false);
    }
  }

  async function submit() {
    const next: Record<string, string> = {};
    if (name.trim() === '') next.name = t('automation.flowNameInvalid');
    if (categoryId === '') next.category = t('automation.categoryRequired');
    if (version.trim() === '') next.version = t('automation.versionRequired');
    setErrors(next);
    if (Object.keys(next).length > 0 || !channel) return;
    setSaving(true);
    setServerError('');
    try {
      const flow = await useAuthStore.getState().api.createAutomationFlow({
        name: name.trim(),
        category_id: Number(categoryId),
        type: channel,
        version_label: version.trim(),
      });
      onClose();
      navigate(`/setup/automation/flows/${flow.id}/canvas`);
    } catch (err) {
      setServerError(t(writeErrorKey(err, 'automation.createFlowError')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogShell
      open={open}
      title={channel ? t('automation.newFlow') : t('automation.selectChannelType')}
      onClose={onClose}
    >
      {!channel ? (
        <div className="mt-2">
          <p className="text-sm text-[var(--omni-text-secondary)]">
            {t('automation.selectChannelTypeSubtitle')}
          </p>
          <div className="mt-4 grid grid-cols-4 gap-2">
            {FLOW_CHANNELS.map((c) => (
              <button
                key={c.value}
                type="button"
                onClick={() => setChannel(c.value)}
                className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-transparent p-3 text-sm text-[var(--omni-text-primary)] hover:border-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)]"
              >
                <ChannelIcon type={c.value} />
                {t(c.labelKey)}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <form
          noValidate
          className="mt-4 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div>
            <label htmlFor="create-flow-name" className={labelClass}>
              {t('automation.typeFlowName')}
            </label>
            <input
              id="create-flow-name"
              aria-describedby={errors.name ? 'CreateFlowDialog-name-error' : undefined}
              maxLength={120}
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <FieldError id={'CreateFlowDialog-name-error'} message={errors.name} />
          </div>
          <div>
            <label htmlFor="create-flow-category" className={labelClass}>
              {t('automation.selectCategory')}
            </label>
            <div className="flex gap-2">
              <select
                id="create-flow-category"
                aria-describedby={errors.category ? 'CreateFlowDialog-category-error' : undefined}
                className={inputClass}
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">{t('automation.selectCategory')}</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <OmniButton variant="secondary" className="shrink-0 whitespace-nowrap" onClick={() => setAddingCategory((v) => !v)}>
                {t('automation.newCategory')}
              </OmniButton>
            </div>
            <FieldError id={'CreateFlowDialog-category-error'} message={errors.category} />
            {addingCategory && (
              <div className="mt-2 flex items-start gap-2">
                <div className="flex-1">
                  <label htmlFor="create-flow-new-category" className={labelClass}>
                    {t('automation.categoryName')}
                  </label>
                  <input
                    id="create-flow-new-category"
                    aria-describedby={errors.newCategory ? 'CreateFlowDialog-newCategory-error' : undefined}
                    maxLength={120}
                    className={inputClass}
                    value={newCategoryName}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      void addCategory();
                    }}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                  />
                  <FieldError id={'CreateFlowDialog-newCategory-error'} message={errors.newCategory} />
                </div>
                <OmniButton
                  variant="secondary"
                  className="mt-6"
                  disabled={saving}
                  onClick={() => void addCategory()}
                >
                  {t('automation.add')}
                </OmniButton>
              </div>
            )}
          </div>
          <div>
            <label htmlFor="create-flow-version" className={labelClass}>
              {t('automation.version')}
            </label>
            <input
              id="create-flow-version"
              aria-describedby={errors.version ? 'CreateFlowDialog-version-error' : undefined}
              maxLength={50}
              className={inputClass}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
            />
            <FieldError id={'CreateFlowDialog-version-error'} message={errors.version} />
          </div>
          <FieldError id={'CreateFlowDialog-server-error'} message={serverError} />
          <div className="flex justify-between gap-2">
            <OmniButton variant="ghost" onClick={() => setChannel(null)}>
              {t('automation.back')}
            </OmniButton>
            <div className="flex gap-2">
              <OmniButton variant="secondary" onClick={onClose}>
                {t('automation.cancel')}
              </OmniButton>
              <OmniButton disabled={saving} type="submit">
                {t('automation.create')}
              </OmniButton>
            </div>
          </div>
        </form>
      )}
    </DialogShell>
  );
}
