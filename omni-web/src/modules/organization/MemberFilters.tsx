import { User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { OmniRole } from '@/app/navigation';
import { OmniCard } from '@/design-system/OmniCard';
import { MEMBER_ROLES } from './memberRoles';

export interface MemberFilterValue {
  q: string;
  role: OmniRole | '';
}

export interface MemberFiltersProps {
  value: MemberFilterValue;
  onChange: (value: MemberFilterValue) => void;
}

const FIELD =
  'h-10 w-full rounded-md border border-[var(--omni-border)] bg-[#F9FAFB] text-sm focus:border-[var(--omni-primary)] focus:outline-none';

/** Username, Roles and Clear Filters: the same card over the users and the invitations. */
export function MemberFilters({ value, onChange }: MemberFiltersProps) {
  const { t } = useTranslation();
  return (
    <OmniCard className="mb-6" padded={false}>
      <div className="flex flex-wrap items-end gap-4 px-6 py-4">
        <div className="flex w-64 max-w-full flex-col gap-1.5">
          <label htmlFor="members-username" className="text-sm font-medium text-[#101828]">
            {t('organization.username')}
          </label>
          <div className="relative">
            <User
              className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
              aria-hidden="true"
            />
            <input
              id="members-username"
              type="text"
              value={value.q}
              placeholder={t('organization.username')}
              onChange={(e) => onChange({ ...value, q: e.target.value })}
              className={`${FIELD} ps-9 pe-3`}
            />
          </div>
        </div>
        <div className="flex w-64 max-w-full flex-col gap-1.5">
          <label htmlFor="members-role" className="text-sm font-medium text-[#101828]">
            {t('organization.roles')}
          </label>
          <select
            id="members-role"
            value={value.role}
            onChange={(e) => onChange({ ...value, role: e.target.value as OmniRole | '' })}
            className={`${FIELD} px-3`}
          >
            <option value="">{t('organization.selectDesiredRole')}</option>
            {MEMBER_ROLES.map((role) => (
              <option key={role} value={role}>
                {t(`roles.${role}`)}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={() => onChange({ q: '', role: '' })}
          className="h-10 cursor-pointer text-sm font-medium text-[var(--omni-primary)] hover:text-[var(--omni-primary-dark)]"
        >
          {t('organization.clearFilters')}
        </button>
      </div>
    </OmniCard>
  );
}
