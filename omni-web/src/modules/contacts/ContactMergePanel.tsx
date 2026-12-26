import { useEffect, useState } from 'react';
import { Merge } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { contactMergeApi, type ContactDuplicatesResponse, type MergeContactSummary } from './contactMergeApi';
import { MergeContactsModal } from './MergeContactsModal';

/** Possible duplicates and the way into the merge window; nothing while the workspace switch is Off. */
export function ContactMergePanel({
  contact,
  fieldLabels,
  onMerged,
}: {
  contact: MergeContactSummary;
  fieldLabels: Record<string, string>;
  onMerged: (contactId: number) => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<ContactDuplicatesResponse | null>(null);
  const [picked, setPicked] = useState<{ other: MergeContactSummary | null } | null>(null);

  // A merge into the contact on screen changes its suggestions without changing its id.
  const [merges, setMerges] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState(null);
    setPicked(null);
    contactMergeApi
      .duplicates(contact.id)
      .then((res) => {
        if (!cancelled) setState(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [contact.id, merges]);

  async function reject(otherId: number): Promise<void> {
    await contactMergeApi.reject(contact.id, otherId);
    setState((s) => s && { ...s, duplicates: s.duplicates.filter((d) => d.contact.id !== otherId) });
  }

  if (!state?.enabled) return null;

  return (
    <div data-testid="contact-merge-panel" className="bg-white rounded-[12px] border border-[#E5E7EB] p-4 space-y-3 text-xs">
      {state.duplicates.length > 0 && (
        <>
          <h3 className="font-semibold text-[#111827]">{t('contactMerge.possibleDuplicate')}</h3>
          {state.duplicates.map(({ contact: other, reasons }) => (
            <div key={other.id} className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 space-y-2">
              <button type="button" className="block w-full text-start cursor-pointer" onClick={() => setPicked({ other })}>
                <span className="block font-semibold text-[#111827]">{other.name}</span>
                <span className="block text-[#6B7280]" dir="ltr">
                  {[other.phone_number, other.email].filter(Boolean).join(' · ')}
                </span>
              </button>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#92400E]">{reasons.map((r) => t(`contactMerge.reasons.${r}`)).join(' · ')}</span>
                <button type="button" className="underline text-[#4B5563] cursor-pointer" onClick={() => void reject(other.id)}>
                  {t('contactMerge.notSame')}
                </button>
              </div>
            </div>
          ))}
        </>
      )}
      <OmniButton variant="secondary" className="h-9 w-full text-xs" onClick={() => setPicked({ other: null })}>
        <Merge className="h-3.5 w-3.5" />
        {t('contactMerge.merge')}
      </OmniButton>
      {picked && (
        <MergeContactsModal
          contact={contact}
          suggestions={state.duplicates.map((d) => d.contact)}
          initialOther={picked.other}
          fieldLabels={fieldLabels}
          onClose={() => setPicked(null)}
          onMerged={(id) => {
            setPicked(null);
            setMerges((n) => n + 1);
            onMerged(id);
          }}
        />
      )}
    </div>
  );
}
