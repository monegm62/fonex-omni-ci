import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { DialogShell, inputClass, labelClass } from '@/modules/automation-studio/automationUi';
import type { ApiKeyInput } from './api';

const LEVELS = ['read', 'write'] as const;

export function ApiKeyForm({
  permissions,
  busy,
  onCreate,
  onClose,
}: {
  /** What the server knows, as "contacts:read". */
  permissions: string[];
  busy: boolean;
  onCreate: (input: ApiKeyInput) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [expiresOn, setExpiresOn] = useState('');
  const [ranges, setRanges] = useState('');
  const resources = [...new Set(permissions.map((permission) => permission.split(':')[0]))];

  function submit() {
    onCreate({
      name: name.trim(),
      permissions: chosen,
      expires_on: expiresOn || null,
      allowed_ranges: ranges.split(/[\s,]+/).filter(Boolean),
    });
  }

  return (
    <DialogShell open title={t('publicApi.generateKey')} onClose={onClose}>
      <form
        data-testid="api-key-form"
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className={labelClass}>
          {t('publicApi.name')}
          <input data-testid="key-name" className={`${inputClass} mt-1`} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="py-1 text-start font-medium">{t('publicApi.permissions')}</th>
              {LEVELS.map((level) => (
                <th key={level} className="w-20 py-1 text-center font-medium">
                  {t(`publicApi.levels.${level}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {resources.map((resource) => (
              <tr key={resource} className="border-t border-[var(--omni-border)]">
                <th scope="row" className="py-1.5 text-start font-normal">
                  {t(`publicApi.resources.${resource}`)}
                </th>
                {LEVELS.map((level) => {
                  const permission = `${resource}:${level}`;
                  return (
                    <td key={level} className="text-center">
                      {permissions.includes(permission) && (
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          aria-label={`${t(`publicApi.resources.${resource}`)}: ${t(`publicApi.levels.${level}`)}`}
                          checked={chosen.includes(permission)}
                          onChange={(e) =>
                            setChosen(e.target.checked ? [...chosen, permission] : chosen.filter((one) => one !== permission))
                          }
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <label className={labelClass}>
          {t('publicApi.endDate')}
          <input data-testid="key-end-date" type="date" className={`${inputClass} mt-1`} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
        </label>
        <div>
          <div className="mb-1 flex items-center gap-1.5">
            <label htmlFor="key-ranges" className="text-sm font-medium">
              {t('publicApi.allowedAddresses')}
            </label>
            <InfoTip text={t('publicApi.allowedAddressesInfo')} />
          </div>
          <textarea id="key-ranges" dir="ltr" rows={2} className={`${inputClass} h-auto py-2 font-mono`} value={ranges} onChange={(e) => setRanges(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <OmniButton variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton type="submit" data-testid="key-create" disabled={busy || !name.trim() || chosen.length === 0}>
            {t('publicApi.generateKey')}
          </OmniButton>
        </div>
      </form>
    </DialogShell>
  );
}
