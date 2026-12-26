import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Check, ChevronsUp, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniBadge } from '@/design-system/OmniBadge';
import type { ChannelSummary, RoutingStrategy, WorkspaceMemberOption } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { InfoTip } from '@/design-system/InfoTip';

interface MemberSelectionState {
  selected: boolean;
  skillsText: string;
  maxCap: string;
  agentReady: boolean;
}

interface WorkgroupFormState {
  name: string;
  priority: number;
  description: string;
  allow_agent_readiness: boolean;
  routing_strategy: RoutingStrategy;
  max_concurrent_conversations: number;
  handover_timeout_sec: number;
  inbox_ids: number[];
}

const DEFAULT_MEMBER_STATE: MemberSelectionState = {
  selected: false,
  skillsText: '',
  maxCap: '',
  agentReady: true,
};

export function WorkgroupWizardView() {
  const { id: editId } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const isEdit = Boolean(editId);
  const [step, setStep] = useState<1 | 2>(1);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState(false);

  const [form, setForm] = useState<WorkgroupFormState>({
    name: '',
    priority: 1,
    description: '',
    allow_agent_readiness: false,
    routing_strategy: 'least_busy',
    max_concurrent_conversations: 5,
    handover_timeout_sec: 60,
    inbox_ids: [],
  });

  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMemberOption[]>([]);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [memberMap, setMemberMap] = useState<Record<number, MemberSelectionState>>({});
  const [memberSearch, setMemberSearch] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function loadInitialData(): Promise<void> {
      try {
        const api = useAuthStore.getState().api;
        const [membersRes, channelsRes] = await Promise.all([
          api.listWorkspaceMembers(),
          api.listChannels().catch(() => ({ channels: [] as ChannelSummary[] })),
        ]);
        if (cancelled) return;
        setWorkspaceMembers(membersRes.members);
        setChannels(channelsRes.channels);

        const initialMap: Record<number, MemberSelectionState> = {};
        for (const m of membersRes.members) {
          initialMap[m.user_id] = { ...DEFAULT_MEMBER_STATE };
        }

        if (editId) {
          const { workgroup } = await api.getWorkgroup(editId);
          if (cancelled) return;
          setForm({
            name: workgroup.name,
            priority: workgroup.priority,
            description: workgroup.description,
            allow_agent_readiness: workgroup.allow_agent_readiness,
            routing_strategy: workgroup.routing_strategy,
            max_concurrent_conversations: workgroup.max_concurrent_conversations,
            handover_timeout_sec: workgroup.handover_timeout_sec,
            inbox_ids: [...workgroup.inbox_ids],
          });
          for (const m of workgroup.members) {
            initialMap[m.user_id] = {
              selected: true,
              skillsText: m.skills.join(', '),
              maxCap: m.max_concurrent_conversations
                ? String(m.max_concurrent_conversations)
                : '',
              agentReady: m.agent_ready,
            };
          }
        }
        setMemberMap(initialMap);
      } catch {
        if (!cancelled) pushToast({ type: 'error', title: t('workgroups.saveFailedToast') });
      }
    }
    void loadInitialData();
    return () => {
      cancelled = true;
    };
  }, [editId, pushToast, t]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return workspaceMembers;
    return workspaceMembers.filter(
      (m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)
    );
  }, [workspaceMembers, memberSearch]);

  const selectedMemberCount = Object.values(memberMap).filter((m) => m.selected).length;

  function updateMember(uid: number, patch: Partial<MemberSelectionState>): void {
    setMemberMap((prev) => ({
      ...prev,
      [uid]: { ...(prev[uid] ?? DEFAULT_MEMBER_STATE), ...patch },
    }));
  }

  function toggleChannelInbox(inboxId: number): void {
    setForm((prev) => ({
      ...prev,
      inbox_ids: prev.inbox_ids.includes(inboxId)
        ? prev.inbox_ids.filter((id) => id !== inboxId)
        : [...prev.inbox_ids, inboxId],
    }));
  }

  function selectAllMembers(): void {
    setMemberMap((prev) => {
      const next = { ...prev };
      for (const m of filteredMembers) {
        next[m.user_id] = { ...(next[m.user_id] ?? DEFAULT_MEMBER_STATE), selected: true };
      }
      return next;
    });
  }

  function clearSelectedMembers(): void {
    setMemberMap((prev) => {
      const next: Record<number, MemberSelectionState> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[Number(k)] = { ...v, selected: false };
      }
      return next;
    });
  }

  function goNext(): void {
    if (!form.name.trim()) {
      setNameError(true);
      return;
    }
    setNameError(false);
    setStep(2);
  }

  async function saveWorkgroup(): Promise<void> {
    if (!form.name.trim()) {
      setNameError(true);
      setStep(1);
      return;
    }
    setNameError(false);
    setSaving(true);

    const membersPayload = Object.entries(memberMap)
      .filter(([, st]) => st.selected)
      .map(([uid, st]) => ({
        user_id: Number(uid),
        skills: st.skillsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        max_concurrent_conversations: st.maxCap.trim() ? Number(st.maxCap) : null,
        agent_ready: st.agentReady,
      }));

    const payload = {
      name: form.name.trim(),
      priority: Number(form.priority),
      description: form.description,
      allow_agent_readiness: form.allow_agent_readiness,
      routing_strategy: form.routing_strategy,
      max_concurrent_conversations: Number(form.max_concurrent_conversations),
      handover_timeout_sec: Number(form.handover_timeout_sec),
      inbox_ids: [...form.inbox_ids],
      members: membersPayload,
    };

    try {
      const api = useAuthStore.getState().api;
      if (isEdit && editId) {
        await api.updateWorkgroup(editId, payload);
        pushToast({ type: 'success', title: t('workgroups.updatedToast') });
      } else {
        await api.createWorkgroup(payload);
        pushToast({ type: 'success', title: t('workgroups.createdToast') });
      }
      void navigate('/supervisor/workgroups');
    } catch {
      pushToast({ type: 'error', title: t('workgroups.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6" data-testid="workgroup-wizard-page">
      <OmniBreadcrumbCard
        items={[
          { label: t('workgroups.title'), to: '/supervisor/workgroups' },
          { label: isEdit ? t('workgroups.editTitle') : t('workgroups.createNew') },
        ]}
      />

      {/* Centered 2-Step Stepper matching [39] */}
      <div className="flex items-center justify-center py-2" data-testid="workgroup-stepper">
        <button
          type="button"
          className="flex flex-col items-center gap-2 cursor-pointer"
          data-testid="wizard-step-1-btn"
          onClick={() => setStep(1)}
        >
          <span
            className={clsx(
              'h-10 w-10 rounded-full flex items-center justify-center text-sm font-bold transition-colors',
              step === 1
                ? 'bg-[var(--omni-primary)] text-white'
                : 'bg-[var(--omni-ready)] text-white'
            )}
          >
            {step === 2 ? <Check className="h-5 w-5" /> : <span>1</span>}
          </span>
          <span
            className={clsx(
              'text-sm',
              step === 1
                ? 'font-bold text-[var(--omni-text-primary)]'
                : 'font-medium text-[var(--omni-text-secondary)]'
            )}
          >
            {t('workgroups.stepGroupInfo')}
          </span>
        </button>

        <div className="w-24 sm:w-32 h-[2px] bg-slate-200 mx-3 -mt-6" />

        <button
          type="button"
          className="flex flex-col items-center gap-2 cursor-pointer"
          data-testid="wizard-step-2-btn"
          onClick={goNext}
        >
          <span
            className={clsx(
              'h-10 w-10 rounded-full flex items-center justify-center text-sm font-bold border transition-colors',
              step === 2
                ? 'bg-[var(--omni-primary)] text-white border-[var(--omni-primary)]'
                : 'bg-white text-[var(--omni-text-secondary)] border-slate-300'
            )}
          >
            2
          </span>
          <span
            className={clsx(
              'text-sm',
              step === 2
                ? 'font-bold text-[var(--omni-text-primary)]'
                : 'font-medium text-[var(--omni-text-secondary)]'
            )}
          >
            {t('workgroups.stepTeamMembers')}
          </span>
        </button>
      </div>

      {step === 1 ? (
        <div
          data-testid="wizard-step-1-panel"
          className="rounded-[12px] bg-white border border-[var(--omni-border)] p-7 shadow-xs space-y-6"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label htmlFor="workgroup-wizard-field-name" className="block text-sm font-semibold text-[var(--omni-text-primary)] mb-2">
                {t('workgroups.fieldName')}
              </label>
              <div
                className={clsx(
                  'flex items-center h-11 rounded-[8px] border bg-white overflow-hidden',
                  nameError
                    ? 'border-[var(--omni-danger)]'
                    : 'border-[var(--omni-border)] focus-within:border-[var(--omni-primary)]'
                )}
              >
                <span className="px-3.5 text-sm font-semibold text-[var(--omni-text-secondary)] border-e border-[var(--omni-border)]">
                  A
                </span>
                <input id="workgroup-wizard-field-name"
                  value={form.name}
                  data-testid="wg-name-input"
                  type="text"
                  placeholder={t('workgroups.fieldNamePlaceholder')}
                  className="flex-1 h-full px-3.5 text-sm text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:outline-none"
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, name: e.target.value }));
                    setNameError(false);
                  }}
                />
              </div>
              {nameError && (
                <p data-testid="wg-name-error" className="mt-1 text-xs text-[var(--omni-danger)]">
                  {t('workgroups.nameRequired')}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="workgroup-wizard-field-priority" className="block text-sm font-semibold text-[var(--omni-text-primary)] mb-2">
                {t('workgroups.fieldPriority')}
              </label>
              <div className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
                <span className="px-3.5 text-[var(--omni-text-muted)] border-e border-[var(--omni-border)]">
                  <ChevronsUp className="h-4 w-4" />
                </span>
                <select id="workgroup-wizard-field-priority"
                  value={form.priority}
                  data-testid="wg-priority-select"
                  className="flex-1 h-full px-3.5 bg-white text-sm text-[var(--omni-text-primary)] focus:outline-none cursor-pointer"
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, priority: Number(e.target.value) }))
                  }
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                    <option key={n} value={n}>
                      {t('workgroups.priorityLevel', { n })}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="workgroup-wizard-field-description" className="block text-sm font-semibold text-[var(--omni-text-primary)] mb-2">
              {t('workgroups.fieldDescription')}
            </label>
            <textarea id="workgroup-wizard-field-description"
              value={form.description}
              data-testid="wg-description-input"
              rows={4}
              placeholder={t('workgroups.fieldDescriptionPlaceholder')}
              className="w-full p-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
            />
          </div>

          <label className="inline-flex items-center gap-2.5 text-sm font-medium text-[var(--omni-text-primary)] cursor-pointer">
            <input
              checked={form.allow_agent_readiness}
              data-testid="wg-allow-readiness-checkbox"
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 accent-[var(--omni-primary)]"
              onChange={(e) =>
                setForm((prev) => ({ ...prev, allow_agent_readiness: e.target.checked }))
              }
            />
            <span>{t('workgroups.allowAgentReadiness')}</span>
          </label>

          <div className="pt-5 border-t border-[var(--omni-border)] space-y-5">
            <h3 className="text-xs font-bold tracking-wider uppercase text-[var(--omni-text-secondary)]">
              {t('workgroups.routingConfigTitle')}
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div>
                <label htmlFor="workgroup-wizard-routing-strategy" className="block text-xs font-semibold text-[var(--omni-text-primary)] mb-1.5">
                  {t('workgroups.routingStrategy')}
                </label>
                <select id="workgroup-wizard-routing-strategy"
                  value={form.routing_strategy}
                  data-testid="wg-strategy-select"
                  className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] bg-white text-sm"
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      routing_strategy: e.target.value as RoutingStrategy,
                    }))
                  }
                >
                  <option value="least_busy">{t('workgroups.strategyLeastBusy')}</option>
                  <option value="round_robin">{t('workgroups.strategyRoundRobin')}</option>
                  <option value="skill">{t('workgroups.strategySkill')}</option>
                </select>
              </div>

              <div>
                <label htmlFor="workgroup-wizard-max-concurrent" className="block text-xs font-semibold text-[var(--omni-text-primary)] mb-1.5">
                  {t('workgroups.maxConcurrent')}
                </label>
                <input id="workgroup-wizard-max-concurrent"
                  value={form.max_concurrent_conversations}
                  data-testid="wg-max-concurrent-input"
                  type="number"
                  min={1}
                  max={100}
                  className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      max_concurrent_conversations: Number(e.target.value),
                    }))
                  }
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center gap-1">
                  <label htmlFor="workgroup-wizard-handover-timeout" className="text-xs font-semibold text-[var(--omni-text-primary)]">
                    {t('workgroups.handoverTimeout')}
                  </label>
                  <InfoTip text={t('workgroups.handoverTimeoutHint')} />
                </div>
                <input id="workgroup-wizard-handover-timeout"
                  value={form.handover_timeout_sec}
                  data-testid="wg-handover-timeout-input"
                  type="number"
                  min={0}
                  max={86400}
                  className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      handover_timeout_sec: Number(e.target.value),
                    }))
                  }
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center gap-1">
                <span id="connected-channels" className="text-xs font-semibold text-[var(--omni-text-primary)]">
                  {t('workgroups.connectedChannels')}
                </span>
                <InfoTip text={t('workgroups.connectedChannelsHint')} />
              </div>
              {channels.length === 0 ? (
                <div className="text-xs text-[var(--omni-text-muted)]">
                  {t('workgroups.noChannelsAvailable')}
                </div>
              ) : (
                <div role="group" aria-labelledby="connected-channels" className="flex flex-wrap gap-2.5">
                  {channels.map((ch) => {
                    const checked = form.inbox_ids.includes(ch.inbox_id);
                    return (
                      <label
                        key={ch.inbox_id}
                        className={clsx(
                          'inline-flex items-center gap-2 rounded-[8px] border px-3 py-2 text-xs font-medium cursor-pointer transition-colors',
                          checked
                            ? 'border-[var(--omni-primary)] bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)]'
                            : 'border-[var(--omni-border)] bg-white text-[var(--omni-text-primary)] hover:bg-slate-50'
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          className="accent-[var(--omni-primary)]"
                          onChange={() => toggleChannelInbox(ch.inbox_id)}
                        />
                        <span>{ch.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          data-testid="wizard-step-2-panel"
          className="rounded-[12px] bg-white border border-[var(--omni-border)] p-7 shadow-xs space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-72">
              <Search className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input
                aria-label={t('workgroups.searchMembers')}
                value={memberSearch}
                data-testid="wg-member-search"
                type="text"
                placeholder={t('workgroups.searchMembers')}
                className="w-full h-10 ps-9 pe-3 rounded-[8px] border border-[var(--omni-border)] text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                onChange={(e) => setMemberSearch(e.target.value)}
              />
            </div>

            <div className="flex items-center gap-3">
              <span data-testid="wg-selected-members-count">
                <OmniBadge tone="teal">
                  {t('workgroups.selectedCount', { count: selectedMemberCount })}
                </OmniBadge>
              </span>
              <button
                type="button"
                className="text-xs font-semibold text-[var(--omni-primary)] hover:underline cursor-pointer"
                onClick={selectAllMembers}
              >
                {t('workgroups.selectAll')}
              </button>
              <button
                type="button"
                className="text-xs font-medium text-[var(--omni-text-secondary)] hover:underline cursor-pointer"
                onClick={clearSelectedMembers}
              >
                {t('workgroups.clearSelection')}
              </button>
            </div>
          </div>

          {filteredMembers.length === 0 ? (
            <div className="py-8 text-center text-sm text-[var(--omni-text-secondary)]">
              {t('workgroups.noMembersAvailable')}
            </div>
          ) : (
            <div className="divide-y divide-[var(--omni-border)] border border-[var(--omni-border)] rounded-[10px]">
              {filteredMembers.map((member) => {
                const st = memberMap[member.user_id] ?? DEFAULT_MEMBER_STATE;
                return (
                  <div
                    key={member.user_id}
                    data-testid={`wg-member-row-${member.user_id}`}
                    className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
                  >
                    <label className="flex items-center gap-3 cursor-pointer min-w-0">
                      <input
                        checked={st.selected}
                        data-testid={`wg-member-checkbox-${member.user_id}`}
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--omni-primary)]"
                        onChange={(e) =>
                          updateMember(member.user_id, { selected: e.target.checked })
                        }
                      />
                      <span className="h-9 w-9 rounded-full bg-[var(--omni-primary)] text-white text-xs font-bold inline-flex items-center justify-center shrink-0">
                        {member.initials}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--omni-text-primary)] truncate">
                          {member.name}
                        </p>
                        <p className="text-xs text-[var(--omni-text-secondary)] truncate">
                          {member.email}
                        </p>
                      </div>
                      <OmniBadge tone="info">{t(`roles.${member.role}`)}</OmniBadge>
                    </label>

                    {st.selected && (
                      <div className="flex flex-wrap items-center gap-2.5 ps-7 md:ps-0">
                        <input
                          aria-label={t('workgroups.memberSkillsPlaceholder')}
                          value={st.skillsText}
                          data-testid={`wg-member-skills-${member.user_id}`}
                          type="text"
                          placeholder={t('workgroups.memberSkillsPlaceholder')}
                          className="h-9 w-56 px-3 rounded-[6px] border border-[var(--omni-border)] text-xs"
                          onChange={(e) =>
                            updateMember(member.user_id, { skillsText: e.target.value })
                          }
                        />
                        <input
                          aria-label={t('workgroups.memberCapPlaceholder')}
                          value={st.maxCap}
                          type="number"
                          min={1}
                          max={100}
                          placeholder={t('workgroups.memberCapPlaceholder')}
                          className="h-9 w-28 px-2.5 rounded-[6px] border border-[var(--omni-border)] text-xs"
                          onChange={(e) =>
                            updateMember(member.user_id, { maxCap: e.target.value })
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Bottom Wizard Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <OmniButton
          variant="secondary"
          data-testid="wg-discard-btn"
          onClick={() => void navigate('/supervisor/workgroups')}
        >
          {t('workgroups.discard')}
        </OmniButton>

        <div className="flex items-center gap-3">
          {step === 2 && (
            <OmniButton
              variant="secondary"
              data-testid="wg-back-btn"
              onClick={() => setStep(1)}
            >
              {t('workgroups.back')}
            </OmniButton>
          )}
          <OmniButton
            variant="secondary"
            data-testid="wg-save-exit-btn"
            disabled={saving}
            onClick={() => void saveWorkgroup()}
          >
            {t('workgroups.saveAndExit')}
          </OmniButton>
          {step === 1 ? (
            <OmniButton variant="primary" data-testid="wg-next-btn" onClick={goNext}>
              {t('workgroups.next')}
            </OmniButton>
          ) : (
            <OmniButton
              variant="primary"
              data-testid="wg-save-btn"
              disabled={saving}
              onClick={() => void saveWorkgroup()}
            >
              {t('workgroups.saveGroup')}
            </OmniButton>
          )}
        </div>
      </div>
    </div>
  );
}
