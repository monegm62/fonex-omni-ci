import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { buttonClass, cardClass, errorText, helpApi, inputClass, primaryClass, type HelpCategory } from './helpApi';

export function HelpCategoriesPanel({ categories, onChange }: { categories: HelpCategory[]; onChange: () => void }) {
  const { t } = useTranslation();
  const empty = { id: null as number | null, name: '', name_ar: '', position: 0 };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);

  async function act(work: () => Promise<unknown>): Promise<void> {
    setError(null);
    try {
      await work();
      setForm(empty);
      onChange();
    } catch (e) {
      setError(errorText(e));
    }
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    const { id, ...body } = form;
    void act(() => helpApi.saveCategory(id, body));
  }

  return (
    <div className={cardClass}>
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}
      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <input className={inputClass} dir="ltr" value={form.name} maxLength={120} placeholder={t('helpCenter.fields.nameEn')} aria-label={t('helpCenter.fields.nameEn')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className={inputClass} dir="rtl" value={form.name_ar} maxLength={120} placeholder={t('helpCenter.fields.nameAr')} aria-label={t('helpCenter.fields.nameAr')} onChange={(e) => setForm({ ...form, name_ar: e.target.value })} />
        <input className={`${inputClass} w-24`} type="number" value={form.position} aria-label={t('helpCenter.fields.order')} title={t('helpCenter.fields.order')} onChange={(e) => setForm({ ...form, position: Number(e.target.value) })} />
        <button type="submit" className={primaryClass} disabled={!form.name.trim()}>{form.id ? t('common.save') : t('helpCenter.newCategory')}</button>
      </form>
      <ul className="divide-y divide-[#F1F5F9] text-[13px]">
        {categories.map((c) => (
          <li key={c.id} className="flex items-center gap-2 py-2">
            <span className="w-10 text-[#6B7280]">{c.position}</span>
            <span className="flex-1">{[c.name, c.name_ar].filter(Boolean).join(' · ')}</span>
            <button type="button" className={buttonClass} onClick={() => setForm({ ...c })}>{t('common.edit')}</button>
            <button type="button" className={buttonClass} onClick={() => void act(() => helpApi.removeCategory(c.id))}>{t('common.delete')}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
