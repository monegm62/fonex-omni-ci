import { Check, Eye, Headphones, ShieldCheck, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { OmniRole } from '@/app/navigation';
import { MEMBER_ROLES } from './memberRoles';

const ROLE_ICONS: Record<OmniRole, typeof Headphones> = {
  collaborator: Eye,
  agent: Headphones,
  supervisor: Users,
  admin: ShieldCheck,
};

export interface RoleCardsProps {
  name: string;
  value: OmniRole | '';
  onChange: (role: OmniRole) => void;
}

/**
 * Assigned-role cards from the Invite New User reference dialog, limited to
 * the three S1 roles. Native radios in a radiogroup; the selected card is
 * marked with a check icon and border, not colour only.
 */
export function RoleCards({ name, value, onChange }: RoleCardsProps) {
  const { t } = useTranslation();

  return (
    <div role="radiogroup" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {MEMBER_ROLES.map((role) => {
        const Icon = ROLE_ICONS[role];
        const selected = value === role;
        return (
          <label
            key={role}
            className={`relative flex cursor-pointer flex-col gap-2 rounded-lg border p-4 transition-colors ${
              selected
                ? 'border-[var(--omni-primary)] bg-[#E0F2F5]'
                : 'border-[var(--omni-border)] bg-white hover:border-[var(--omni-primary)]'
            }`}
          >
            <span className="flex items-center justify-between">
              <Icon className="h-5 w-5 text-[var(--omni-primary)]" aria-hidden="true" />
              {selected && (
                <Check className="h-5 w-5 text-[var(--omni-primary)]" aria-hidden="true" />
              )}
            </span>
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name={name}
                value={role}
                checked={selected}
                onChange={() => onChange(role)}
                className="h-4 w-4 accent-[var(--omni-primary)]"
              />
              <span className="text-sm font-semibold text-[#101828]">{t(`roles.${role}`)}</span>
            </span>
            <span className="text-xs leading-relaxed text-[var(--omni-text-secondary)]">
              {t(`organization.roleDescriptions.${role}`)}
            </span>
          </label>
        );
      })}
    </div>
  );
}
