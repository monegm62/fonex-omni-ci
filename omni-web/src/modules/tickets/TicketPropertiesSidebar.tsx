import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TicketOptionsResponse } from '@/app/api';
import { ZoneTip } from '@/design-system/ZoneTip';

export interface TicketPropertiesModel {
  ticket_type: string;
  priority: string;
  inbox_id: string;
  workgroup_id: string;
  assignee_id: string;
  status: string;
  due_at: string;
  contact_id: string;
}

export interface TicketPropertiesSidebarProps {
  value: TicketPropertiesModel;
  onChange: (value: TicketPropertiesModel) => void;
  options: TicketOptionsResponse | null;
  contacts?: Array<{ id: number; name: string; email?: string | null }>;
  requireWorkgroup?: boolean;
  compact?: boolean;
}

const DEFAULT_TYPES = [
  'problem',
  'task',
  'question',
  'inquiry',
  'complaint',
  'request',
  'incident',
  'order_issue',
  'technical',
];
const DEFAULT_PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const DEFAULT_STATUSES = ['open', 'in_progress', 'pending', 'resolved', 'closed'];

export function TicketPropertiesSidebar({
  value,
  onChange,
  options,
  contacts,
  requireWorkgroup = false,
  compact = false,
}: TicketPropertiesSidebarProps) {
  const { t } = useTranslation();

  function update<K extends keyof TicketPropertiesModel>(key: K, val: string): void {
    onChange({ ...value, [key]: val });
  }

  const filteredAssignees = useMemo(() => {
    const all = options?.assignees || [];
    const wgId = value.workgroup_id ? Number(value.workgroup_id) : null;
    if (!wgId) return all;
    const inWg = all.filter((a) => a.workgroup_ids.includes(wgId));
    return inWg.length > 0 ? inWg : all;
  }, [options?.assignees, value.workgroup_id]);

  return (
    <div
      data-testid="ticket-properties-sidebar"
      className={
        compact
          ? 'grid grid-cols-2 gap-3'
          : 'bg-white rounded-[12px] border border-[#E5E7EB] p-5 space-y-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)]'
      }
    >
      {!compact && (
        <h2 className="text-[15px] font-semibold text-[#111827] pb-2 border-b border-[#F1F5F9]">
          {t('tickets.form.properties')}
        </h2>
      )}

      <div>
        <label htmlFor="ticket-properties-type" className="block text-xs font-medium text-[#374151] mb-1">
          {t('tickets.fields.type')} <span className="text-red-600">*</span>
        </label>
        <select id="ticket-properties-type"
          value={value.ticket_type}
          required
          data-testid="ticket-prop-type"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('ticket_type', e.target.value)}
        >
          <option value="" disabled>
            {t('tickets.placeholders.selectType')}
          </option>
          {(options?.types || DEFAULT_TYPES).map((typeKey) => (
            <option key={typeKey} value={typeKey}>
              {t(`tickets.types.${typeKey}`)}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="ticket-properties-priority" className="block text-xs font-medium text-[#374151] mb-1">
          {t('tickets.fields.priority')}
        </label>
        <select id="ticket-properties-priority"
          value={value.priority}
          data-testid="ticket-prop-priority"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('priority', e.target.value)}
        >
          <option value="">{t('tickets.placeholders.selectPriority')}</option>
          {(options?.priorities || DEFAULT_PRIORITIES).map((p) => (
            <option key={p} value={p}>
              {t(`tickets.priorities.${p}`)}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="ticket-properties-channel" className="block text-xs font-medium text-[#374151] mb-1">
          {t('tickets.fields.channel')}
        </label>
        <select id="ticket-properties-channel"
          value={value.inbox_id}
          data-testid="ticket-prop-channel"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('inbox_id', e.target.value)}
        >
          <option value="">{t('tickets.placeholders.chooseField')}</option>
          {(options?.channels || []).map((ch) => (
            <option key={ch.inbox_id} value={String(ch.inbox_id)}>
              {ch.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="ticket-properties-workgroup" className="block text-xs font-medium text-[#374151] mb-1">
          {t('tickets.fields.workgroup')}{' '}
          {requireWorkgroup && <span className="text-red-600">*</span>}
        </label>
        <select id="ticket-properties-workgroup"
          value={value.workgroup_id}
          required={requireWorkgroup}
          data-testid="ticket-prop-workgroup"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('workgroup_id', e.target.value)}
        >
          <option value="">{t('tickets.placeholders.chooseField')}</option>
          {(options?.workgroups || []).map((wg) => (
            <option key={wg.id} value={String(wg.id)}>
              {wg.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="ticket-properties-assignee" className="block text-xs font-medium text-[#374151] mb-1">
          {t('tickets.fields.assignee')}
        </label>
        <select id="ticket-properties-assignee"
          value={value.assignee_id}
          data-testid="ticket-prop-assignee"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('assignee_id', e.target.value)}
        >
          <option value="">{t('tickets.placeholders.chooseField')}</option>
          {filteredAssignees.map((u) => (
            <option key={u.id} value={String(u.id)}>
              {u.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="ticket-properties-status" className="block text-xs font-medium text-[#374151] mb-1">
          {t('tickets.fields.status')} <span className="text-red-600">*</span>
        </label>
        <select id="ticket-properties-status"
          value={value.status}
          required
          data-testid="ticket-prop-status"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('status', e.target.value)}
        >
          {(options?.statuses || DEFAULT_STATUSES).map((st) => (
            <option key={st} value={st}>
              {t(`tickets.statuses.${st}`)}
            </option>
          ))}
        </select>
      </div>

      <div>
        <div className="mb-1 flex items-center gap-1">
          <label htmlFor="ticket-properties-due-date" className="text-xs font-medium text-[#374151]">
            {t('tickets.fields.dueDate')}
          </label>
          <ZoneTip />
        </div>
        <input id="ticket-properties-due-date"
          value={value.due_at}
          type="datetime-local"
          data-testid="ticket-prop-due-date"
          className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => update('due_at', e.target.value)}
        />
      </div>

      {!compact && contacts && contacts.length > 0 && (
        <div>
          <label htmlFor="ticket-properties-contact" className="block text-xs font-medium text-[#374151] mb-1">
            {t('tickets.fields.contact')}
          </label>
          <select id="ticket-properties-contact"
            value={value.contact_id}
            data-testid="ticket-prop-contact"
            className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => update('contact_id', e.target.value)}
          >
            <option value="">{t('tickets.placeholders.chooseField')}</option>
            {contacts.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
                {c.email ? ` (${c.email})` : ''}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
