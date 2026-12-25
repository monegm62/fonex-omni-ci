import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  type AgentCapacity,
  type WorkspaceMember,
} from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

// Phase 11 B2 + review fixes F6, F15, F16:
// - Chat and Email capacity only (call capacity is out of scope).
// - Until settings are loaded: no form and no save, only error + "Try again" (F6).
// - Refresh with unsaved changes asks confirmation first (F6).
// - Responsive card layout on mobile (375 px) so inputs and Save are always visible (F15).
const MEDIA = ['chat', 'email'] as const;
type Medium = (typeof MEDIA)[number];

interface MemberDraft {
  chat: string;
  email: string;
}

function parseRequiredCapacity(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return num >= 0 && num <= 100 ? num : null;
}

function parseOptionalCapacity(value: string): { valid: boolean; value: number | null } {
  const trimmed = value.trim();
  if (trimmed === '') return { valid: true, value: null };
  const parsed = parseRequiredCapacity(trimmed);
  return parsed === null ? { valid: false, value: null } : { valid: true, value: parsed };
}

function draftOf(member: WorkspaceMember): MemberDraft {
  return {
    chat: member.capacity?.chat != null ? String(member.capacity.chat) : '',
    email: member.capacity?.email != null ? String(member.capacity.email) : '',
  };
}

export function CapacitySettingsView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [loaded, setLoaded] = useState(false);
  const [savedWorkspace, setSavedWorkspace] = useState<{ check: boolean; defaultCap: string }>({
    check: false,
    defaultCap: '5',
  });
  const [checkOnCapacity, setCheckOnCapacity] = useState(false);
  const [defaultCapacity, setDefaultCapacity] = useState('5');
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [drafts, setDrafts] = useState<Record<number, MemberDraft>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [savingMemberId, setSavingMemberId] = useState<number | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [memberErrors, setMemberErrors] = useState<Record<number, string>>({});
  const [confirmRefreshOpen, setConfirmRefreshOpen] = useState(false);
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setLoadError(false);
    try {
      const api = useAuthStore.getState().api;
      const [settingsRes, membersRes] = await Promise.all([
        api.getCapacitySettings(),
        api.listMembers(),
      ]);
      if (requestId !== requestIdRef.current) return;
      const settings = settingsRes.capacity_settings;
      const defaultStr = String(settings.agents_capacity);
      setCheckOnCapacity(settings.check_on_agents_capacity);
      setDefaultCapacity(defaultStr);
      setSavedWorkspace({ check: settings.check_on_agents_capacity, defaultCap: defaultStr });
      setMembers(membersRes.members);
      setDrafts(Object.fromEntries(membersRes.members.map((m) => [m.user_id, draftOf(m)])));
      setLoaded(true);
    } catch {
      if (requestId === requestIdRef.current) setLoadError(true);
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const hasUnsavedChanges = useMemo(() => {
    if (!loaded) return false;
    if (checkOnCapacity !== savedWorkspace.check || defaultCapacity !== savedWorkspace.defaultCap) {
      return true;
    }
    return members.some((m) => {
      const saved = draftOf(m);
      const curr = drafts[m.user_id];
      return Boolean(curr && (curr.chat !== saved.chat || curr.email !== saved.email));
    });
  }, [loaded, checkOnCapacity, defaultCapacity, savedWorkspace, members, drafts]);

  function handleRefreshClick(): void {
    if (hasUnsavedChanges) {
      setConfirmRefreshOpen(true);
      return;
    }
    void load();
  }

  async function saveWorkspace(): Promise<void> {
    if (savingWorkspace || !loaded) return;
    const parsed = parseRequiredCapacity(defaultCapacity);
    if (parsed === null) {
      setWorkspaceError(t('capacity.validation'));
      return;
    }
    setSavingWorkspace(true);
    setWorkspaceError(null);
    try {
      const res = await useAuthStore.getState().api.updateCapacitySettings({
        check_on_agents_capacity: checkOnCapacity,
        agents_capacity: parsed,
      });
      const defaultStr = String(res.capacity_settings.agents_capacity);
      setCheckOnCapacity(res.capacity_settings.check_on_agents_capacity);
      setDefaultCapacity(defaultStr);
      setSavedWorkspace({ check: res.capacity_settings.check_on_agents_capacity, defaultCap: defaultStr });
      pushToast({ type: 'success', title: t('capacity.saved') });
    } catch (err) {
      setWorkspaceError(err instanceof ApiError && err.message ? err.message : t('capacity.saveError'));
    } finally {
      setSavingWorkspace(false);
    }
  }

  async function saveMember(member: WorkspaceMember): Promise<void> {
    if (savingMemberId !== null || !loaded) return;
    const draft = drafts[member.user_id] ?? { chat: '', email: '' };
    const capacity: AgentCapacity = { chat: null, email: null };
    for (const medium of MEDIA) {
      const parsed = parseOptionalCapacity(draft[medium]);
      if (!parsed.valid) {
        setMemberErrors((prev) => ({ ...prev, [member.user_id]: t('capacity.validation') }));
        return;
      }
      capacity[medium] = parsed.value;
    }
    setSavingMemberId(member.user_id);
    setMemberErrors((prev) => ({ ...prev, [member.user_id]: '' }));
    try {
      const res = await useAuthStore.getState().api.updateMemberCapacity(member.user_id, capacity);
      setMembers((prev) => prev.map((m) => (m.user_id === member.user_id ? res.member : m)));
      setDrafts((prev) => ({ ...prev, [member.user_id]: draftOf(res.member) }));
      pushToast({ type: 'success', title: t('capacity.saved') });
    } catch (err) {
      setMemberErrors((prev) => ({
        ...prev,
        [member.user_id]: err instanceof ApiError && err.message ? err.message : t('capacity.saveError'),
      }));
    } finally {
      setSavingMemberId(null);
    }
  }

  const inputClass =
    'w-24 h-10 px-3 rounded-lg border border-[#D1D5DB] bg-white text-[13px] text-[#1A1D24] focus:outline-none focus:border-[var(--omni-primary)]';

  // F6: Until settings are loaded, show ONLY loading or error + "Try again" (never render form/save).
  if (!loaded) {
    return (
      <div className="space-y-5" data-testid="capacity-settings-view">
        <OmniBreadcrumbCard items={[{ label: t('capacity.title') }]} />
        {loadError ? (
          <OmniCard>
            <div className="flex flex-col items-start gap-3" data-testid="capacity-load-error">
              <p role="alert" className="text-sm text-[var(--omni-danger)]">
                {t('capacity.loadError')}
              </p>
              <OmniButton
                variant="secondary"
                data-testid="capacity-try-again-btn"
                onClick={() => void load()}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>{t('capacity.tryAgain')}</span>
              </OmniButton>
            </div>
          </OmniCard>
        ) : (
          <div className="p-6 text-sm text-[var(--omni-text-secondary)]">{t('app.loading')}</div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="capacity-settings-view">
      <OmniBreadcrumbCard
        items={[{ label: t('capacity.title') }]}
        actions={
          <OmniButton
            variant="secondary"
            data-testid="capacity-refresh-btn"
            onClick={handleRefreshClick}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{t('capacity.refresh')}</span>
          </OmniButton>
        }
      />

      {loadError && (
        <div
          role="alert"
          data-testid="capacity-load-error"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-[var(--omni-danger)]"
        >
          {t('capacity.loadError')}
        </div>
      )}

      <OmniCard>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-sm font-medium text-[var(--omni-text-primary)] cursor-pointer">
              <input
                type="checkbox"
                data-testid="capacity-check-toggle"
                checked={checkOnCapacity}
                onChange={(e) => setCheckOnCapacity(e.target.checked)}
              />
              <span>{t('capacity.checkOnAgentsCapacity')}</span>
              <InfoTip
                text={t('capacity.checkOnAgentsCapacityInfo')}
                testId="capacity-check-info"
              />
            </label>

            <div className="flex flex-col gap-1 text-[13px] font-medium text-[#1A1D24]">
              <span className="flex items-center gap-1">
                <label htmlFor="capacity-default">{t('capacity.defaultCapacity')}</label>
                <InfoTip
                  text={t('capacity.defaultCapacityInfo')}
                  testId="capacity-default-info"
                />
              </span>
              <input
                id="capacity-default"
                data-testid="capacity-default-input"
                type="number"
                min={0}
                max={100}
                step={1}
                inputMode="numeric"
                value={defaultCapacity}
                onChange={(e) => setDefaultCapacity(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <OmniButton
            data-testid="capacity-save-workspace-btn"
            disabled={savingWorkspace}
            onClick={() => void saveWorkspace()}
          >
            {t('capacity.saveDefaultSettings')}
          </OmniButton>
        </div>

        {workspaceError && (
          <p role="alert" data-testid="capacity-workspace-error" className="mt-3 text-xs font-medium text-[var(--omni-danger)]">
            {workspaceError}
          </p>
        )}
      </OmniCard>

      <OmniCard>
        {loading && members.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6B7280]">{t('app.loading')}</div>
        ) : members.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6B7280]" data-testid="capacity-empty">
            {t('capacity.empty')}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-start border-collapse">
                <thead>
                  <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                    <th className="py-3 px-4 text-start">{t('capacity.agent')}</th>
                    {MEDIA.map((medium) => (
                      <th key={medium} className="py-3 px-3 text-start">
                        {t(`capacity.${medium}Capacity`)}
                      </th>
                    ))}
                    <th className="py-3 px-4 text-start">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
                  {members.map((member) => (
                    <tr key={member.user_id} data-testid={`capacity-member-${member.user_id}`}>
                      <td className="py-3 px-4">
                        <div className="font-medium">{member.name}</div>
                        <div className="text-[11px] text-[#6B7280]">{member.email}</div>
                        {memberErrors[member.user_id] && (
                          <p role="alert" className="text-xs font-medium text-[var(--omni-danger)] mt-1">
                            {memberErrors[member.user_id]}
                          </p>
                        )}
                      </td>
                      {MEDIA.map((medium: Medium) => (
                        <td key={medium} className="py-3 px-3">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={1}
                            inputMode="numeric"
                            placeholder={defaultCapacity}
                            data-testid={`capacity-${medium}-${member.user_id}`}
                            aria-label={`${t(`capacity.${medium}Capacity`)} ${member.name}`}
                            value={drafts[member.user_id]?.[medium] ?? ''}
                            onChange={(e) =>
                              setDrafts((prev) => ({
                                ...prev,
                                [member.user_id]: {
                                  ...(prev[member.user_id] ?? { chat: '', email: '' }),
                                  [medium]: e.target.value,
                                },
                              }))
                            }
                            className={inputClass}
                          />
                        </td>
                      ))}
                      <td className="py-3 px-4">
                        <OmniButton
                          variant="secondary"
                          data-testid={`capacity-save-member-${member.user_id}`}
                          disabled={savingMemberId !== null}
                          aria-label={t('capacity.saveAgent', { name: member.name })}
                          onClick={() => void saveMember(member)}
                        >
                          {t('app.save')}
                        </OmniButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* F15: Mobile card layout (375 px) — every input & Save visible with zero horizontal scroll */}
            <div className="md:hidden space-y-3" data-testid="capacity-mobile-cards">
              {members.map((member) => (
                <div
                  key={member.user_id}
                  data-testid={`capacity-card-${member.user_id}`}
                  className="rounded-lg border border-[var(--omni-border)] p-3.5 space-y-3"
                >
                  <div>
                    <div className="text-sm font-medium text-[var(--omni-text-primary)]">{member.name}</div>
                    <div className="text-xs text-[var(--omni-text-muted)] break-all">{member.email}</div>
                    {memberErrors[member.user_id] && (
                      <p role="alert" className="text-xs font-medium text-[var(--omni-danger)] mt-1">
                        {memberErrors[member.user_id]}
                      </p>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    {MEDIA.map((medium: Medium) => (
                      <label key={medium} className="flex flex-col gap-1 text-xs font-medium text-[var(--omni-text-secondary)]">
                        <span>{t(`capacity.${medium}Capacity`)}</span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          inputMode="numeric"
                          placeholder={defaultCapacity}
                          value={drafts[member.user_id]?.[medium] ?? ''}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [member.user_id]: {
                                ...(prev[member.user_id] ?? { chat: '', email: '' }),
                                [medium]: e.target.value,
                              },
                            }))
                          }
                          className="w-full h-10 px-3 rounded-lg border border-[#D1D5DB] bg-white text-[13px] text-[#1A1D24]"
                        />
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end">
                    <OmniButton
                      variant="secondary"
                      disabled={savingMemberId !== null}
                      onClick={() => void saveMember(member)}
                    >
                      {t('app.save')}
                    </OmniButton>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </OmniCard>

      <Modal
        open={confirmRefreshOpen}
        onClose={() => setConfirmRefreshOpen(false)}
        testId="capacity-unsaved-modal"
        ariaLabel={t('businessInfo.unsavedChanges')}
        panelClassName="w-full max-w-md rounded-[12px] bg-white p-6 shadow-xl border border-[var(--omni-border)] space-y-4"
      >
        <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
          {t('businessInfo.unsavedChanges')}
        </h2>
        <p className="text-sm text-[var(--omni-text-secondary)]">
          {t('capacity.unsavedRefreshText')}
        </p>
        <div className="flex justify-end gap-3">
          <OmniButton
            variant="secondary"
            data-testid="capacity-unsaved-stay"
            onClick={() => setConfirmRefreshOpen(false)}
          >
            {t('businessInfo.stay')}
          </OmniButton>
          <OmniButton
            variant="danger"
            data-testid="capacity-unsaved-discard"
            onClick={() => {
              setConfirmRefreshOpen(false);
              void load();
            }}
          >
            {t('businessInfo.discard')}
          </OmniButton>
        </div>
      </Modal>
    </div>
  );
}
