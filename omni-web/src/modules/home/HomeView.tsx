import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import {
  CheckCircle2,
  Globe,
  Instagram,
  Mail,
  MessageCircle,
  MessageSquare,
  MessagesSquare,
  Send,
  Shield,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { InfoTip } from '@/design-system/InfoTip';
import type { ChannelKind, ChannelLimitInfo, HomeReportsSummaryResponse } from '@/app/api';
import { arePhasePlaceholdersEnabled } from '@/app/featureFlags';
import { useAuthStore } from '@/stores/auth.store';
import { onboardingSkipStorageKey, readOnboardingSkipped } from './onboardingSkip';

/** Change against the previous period: the arrow points the way the number went. */
function TrendLine({ testId, delta }: { testId: string; delta?: number }) {
  const { t } = useTranslation();
  const down = delta != null && delta < 0;
  const Icon = down ? TrendingDown : TrendingUp;
  return (
    <p
      className={`mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium ${down ? 'text-[var(--omni-danger-dark)]' : 'text-[var(--omni-ready)]'}`}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      <span dir={delta != null ? 'ltr' : undefined} data-testid={testId}>
        {delta != null ? `${delta >= 0 ? '+' : ''}${delta}%` : t('home.emptyMetricHint')}
      </span>
    </p>
  );
}

export function HomeView() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.role);
  const activeWorkspace = useAuthStore((s) => s.activeWorkspace);
  const supportUrl = useAuthStore((s) => s.supportUrl);

  const placeholdersEnabled = arePhasePlaceholdersEnabled();
  const [channelLimits, setChannelLimits] = useState<Partial<Record<ChannelKind, ChannelLimitInfo>>>(
    {}
  );
  const [homeSummary, setHomeSummary] = useState<HomeReportsSummaryResponse | null>(null);
  const [teamMembersCount, setTeamMembersCount] = useState<number | null>(null);
  const [hasConversation, setHasConversation] = useState<boolean | null>(null);
  const [onboardingLoaded, setOnboardingLoaded] = useState(false);
  // R8 F16: "Skip for now" belongs to one user in one workspace, so the
  // stored flag is keyed by both ids.
  const onboardingSkipKey = onboardingSkipStorageKey(user?.id, activeWorkspace?.id);
  const [skippedKey, setSkippedKey] = useState<string | null>(null);
  const onboardingSkipped =
    skippedKey === onboardingSkipKey || readOnboardingSkipped(onboardingSkipKey);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      const api = useAuthStore.getState().api;
      const [channelsRes, summaryRes, membersRes, conversationsRes] = await Promise.all([
        api.listChannels({ per_page: 1 }).catch(() => ({ limits: {} })),
        api.getHomeReportsSummary().catch(() => null),
        api.listWorkspaceMembers().catch(() => null),
        api.listInboxConversations({ per_page: 1 }).catch(() => null),
      ]);
      if (!cancelled) {
        setChannelLimits(channelsRes.limits ?? {});
        setHomeSummary(summaryRes);
        setTeamMembersCount(membersRes?.members?.length ?? null);
        setHasConversation(
          conversationsRes
            ? (conversationsRes.meta?.total ?? conversationsRes.conversations?.length ?? 0) > 0
            : null
        );
        setOnboardingLoaded(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const totalConnectedChannels = Object.values(channelLimits).reduce(
    (sum, item) => sum + (item?.used ?? 0),
    0
  );

  // R7 C8 onboarding milestones, driven by real state: users invited
  // (more than one workspace member), channels connected, and a first
  // conversation exists.
  const onboardingMilestones = [
    {
      id: 'invite-team',
      label: t('home.onboardingInviteTeam'),
      completed: (teamMembersCount ?? activeWorkspace?.users_count ?? 1) > 1,
      to: placeholdersEnabled ? '/organization/users' : '/account-settings',
    },
    {
      id: 'connect-channels',
      label: t('home.onboardingConnectChannels'),
      completed: totalConnectedChannels > 0,
      to: '/setup/channels',
    },
    {
      id: 'try-conversation',
      label: t('home.onboardingTryConversation'),
      completed:
        hasConversation ??
        ((homeSummary?.last_24h?.count ?? 0) > 0 || (homeSummary?.this_week?.count ?? 0) > 0),
      to: '/service-desk/inbox',
    },
  ];

  // R8 F16: the banner removes itself once all three milestones are done
  // (and is not drawn before the real state has loaded).
  const onboardingComplete = onboardingMilestones.every((milestone) => milestone.completed);
  const showOnboardingBanner = onboardingLoaded && !onboardingSkipped && !onboardingComplete;

  function skipOnboarding(): void {
    setSkippedKey(onboardingSkipKey);
    try {
      window.localStorage.setItem(onboardingSkipKey, '1');
    } catch {
      // Dismissal still applies for this session.
    }
  }

  const setupSteps = [
    {
      id: 'languages',
      label: t('home.stepSetupLanguages'),
      completed: Boolean(user?.preferred_locale),
      to: role === 'admin' ? '/setup/language' : '/account-settings',
    },
    {
      id: 'profile',
      label: t('home.stepPersonalProfile'),
      completed: Boolean(user?.name),
      to: '/account-settings',
    },
    {
      id: 'business-info',
      label: t('home.stepBusinessInfo'),
      completed: false,
      to: placeholdersEnabled ? '/organization/business-info' : '/account-settings',
    },
    {
      id: 'channels',
      label: t('home.stepConnectChannels'),
      completed: totalConnectedChannels > 0,
      to: role === 'admin' ? '/setup/channels' : null,
    },
    {
      id: 'team',
      label: t('home.stepInviteTeam'),
      completed: (teamMembersCount ?? 1) > 1,
      to: placeholdersEnabled ? '/organization/users' : null,
    },
    // The box at the top asks for these two already.
  ].filter((step) => !(showOnboardingBanner && ['channels', 'team'].includes(step.id)));

  function formatChannelStatus(kind: ChannelKind): string {
    const info = channelLimits[kind];
    const used = info?.used ?? 0;
    const limit = info?.limit ?? null;
    if (limit !== null) {
      return t('home.connectedChannelsRatio', { count: used, limit });
    }
    return t('home.connectedChannelsCount', { count: used });
  }

  const channelRows = [
    {
      id: 'webchat',
      Icon: Globe,
      iconColor: 'text-[var(--omni-primary)]',
      name: t('home.channelWebchat'),
      status: formatChannelStatus('webchat'),
      to: '/setup/channels',
    },
    {
      id: 'whatsapp_cloud',
      Icon: MessageCircle,
      iconColor: 'text-[#16A34A]',
      name: t('home.channelWhatsapp'),
      status: formatChannelStatus('whatsapp_cloud'),
      to: '/setup/channels',
    },
    {
      id: 'messenger',
      Icon: Send,
      iconColor: 'text-[#2563EB]',
      name: t('home.channelMessenger'),
      status: formatChannelStatus('messenger'),
      to: '/setup/channels',
    },
    {
      id: 'instagram_dm',
      Icon: Instagram,
      iconColor: 'text-[#E1306C]',
      name: t('home.channelInstagram'),
      status: formatChannelStatus('instagram_dm'),
      to: '/setup/channels',
    },
    {
      id: 'email',
      Icon: Mail,
      iconColor: 'text-[#475569]',
      name: t('home.channelEmail'),
      status: formatChannelStatus('email'),
      to: '/setup/channels',
    },
  ];

  function navigateIfAvailable(to: string | null): void {
    if (!to) return;
    void navigate(to);
  }

  return (
    <div data-testid="home-view" className="space-y-5">
      {showOnboardingBanner && (
        <section
          data-testid="home-onboarding-banner"
          className="rounded-[12px] border border-[#E5E7EB] bg-white p-6 shadow-xs"
        >
          <div className="flex items-start justify-between gap-4">
            <h1 className="text-[18px] font-semibold text-[#1A1D24]">{t('home.onboardingTitle')}</h1>
            <button
              type="button"
              data-testid="home-onboarding-skip"
              onClick={skipOnboarding}
              className="shrink-0 text-[13px] font-medium text-[#6B7280] hover:text-[#1A1D24] hover:underline cursor-pointer"
            >
              {t('home.onboardingSkip')}
            </button>
          </div>
          <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
            {onboardingMilestones.map((milestone) => (
              <div
                key={milestone.id}
                data-testid={`home-onboarding-${milestone.id}`}
                className="rounded-[10px] border border-[#E5E7EB] bg-[#F9FAFB] p-4"
              >
                {milestone.completed ? (
                  <>
                    <p className="text-[14px] font-semibold text-[#1A1D24]">{milestone.label}</p>
                    <p className="mt-2 text-[13px] font-medium text-[var(--omni-success)]">{t('home.onboardingCompleted')}</p>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid={`home-onboarding-${milestone.id}-link`}
                    onClick={() => void navigate(milestone.to)}
                    className="text-start text-[14px] font-semibold text-[var(--omni-primary)] hover:underline cursor-pointer"
                  >
                    {milestone.label}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {/* Top Row: Teal "Last 24 hours" Hero Card + "Learn More" Card matching [03] */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section
          data-testid="home-last-24h-card"
          className={clsx(supportUrl ? 'lg:col-span-9' : 'lg:col-span-12', 'rounded-[12px] bg-[var(--omni-primary)] p-6 text-white shadow-xs')}
        >
          <div className="flex items-center justify-between gap-4 mb-5">
            <h1 className="text-[20px] font-semibold tracking-tight">{t('home.last24Hours')}</h1>
            {role !== 'agent' && (
              <button
                type="button"
                data-testid="home-view-all-reports-btn"
                className="text-[14px] font-medium text-white hover:underline cursor-pointer"
                onClick={() => void navigate('/supervisor/reports')}
              >
                {t('home.viewAllReports')}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="rounded-[10px] bg-white p-6 text-[var(--omni-text-primary)] shadow-xs">
              <div className="flex items-center justify-between gap-3.5">
                <div className="flex items-center gap-3.5">
                  <div className="h-11 w-11 rounded-full bg-[#E0F7FA] text-[var(--omni-primary)] flex items-center justify-center shrink-0">
                    <MessageSquare className="h-5 w-5" />
                  </div>
                  <span data-testid="home-live-count" className="text-[32px] font-bold leading-none tracking-tight tabular-nums">
                    {homeSummary?.last_24h?.count?.toLocaleString() ?? '—'}
                  </span>
                </div>
                <InfoTip
                  testId="home-live-info"
                  text={t('reports.homeLiveTooltip', { tz: resolveWorkspaceTimezone(homeSummary?.timezone ?? activeWorkspace?.timezone) })}
                />
              </div>
              <p className="mt-4 text-[16px] font-medium text-[var(--omni-text-primary)] leading-snug">
                {t('home.liveConversations')}
              </p>
              <TrendLine testId="home-live-delta" delta={homeSummary?.last_24h?.delta_pct} />
            </div>

            <div className="rounded-[10px] bg-white p-6 text-[var(--omni-text-primary)] shadow-xs">
              <div className="flex items-center justify-between gap-3.5">
                <div className="flex items-center gap-3.5">
                  <div className="h-11 w-11 rounded-full bg-[#F3E8FF] text-[#9333EA] flex items-center justify-center shrink-0">
                    <MessagesSquare className="h-5 w-5" />
                  </div>
                  <span data-testid="home-week-count" className="text-[32px] font-bold leading-none tracking-tight tabular-nums">
                    {homeSummary?.this_week?.count?.toLocaleString() ?? '—'}
                  </span>
                </div>
                <InfoTip
                  testId="home-week-info"
                  text={t('reports.homeWeekTooltip', { tz: resolveWorkspaceTimezone(homeSummary?.timezone ?? activeWorkspace?.timezone) })}
                />
              </div>
              <p className="mt-4 text-[16px] font-medium text-[var(--omni-text-primary)] leading-snug">
                {t('home.conversationsThisWeek')}
              </p>
              <TrendLine testId="home-week-delta" delta={homeSummary?.this_week?.delta_pct} />
            </div>
          </div>
        </section>

        {/* Without an address there are no links to promise. */}
        {supportUrl && (
          <OmniCard data-testid="home-learn-more-card" className="lg:col-span-3 flex flex-col justify-between">
            <div>
              <h2 className="text-[19px] font-semibold text-[var(--omni-text-primary)]">
                {t('home.learnMoreTitle')}
              </h2>
              <p className="mt-2.5 text-[14px] text-[var(--omni-text-secondary)] leading-relaxed">
                {t('home.learnMoreDescription')}
              </p>
            </div>

            <a
              href={supportUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="home-support-center-btn"
              className="omni-btn mt-6 inline-flex w-full items-center justify-center border border-[#D0D5DD] bg-white px-4 text-[var(--omni-primary)] hover:bg-[#F9FAFB]"
            >
              {t('home.supportCenter')}
            </a>
          </OmniCard>
        )}
      </div>

      {/* Bottom Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <OmniCard data-testid="home-setup-completion-card" className="lg:col-span-3">
          <h2 className="text-[18px] font-semibold text-[var(--omni-text-primary)] mb-5">
            {t('home.setupCompletionTitle')}
          </h2>

          <ol className="relative space-y-5">
            {setupSteps.map((step, idx) => (
              <li key={step.id} className="relative flex items-center gap-3.5">
                {idx < setupSteps.length - 1 && (
                  <span
                    className="absolute top-6 start-[11px] w-[1.5px] h-7 bg-[var(--omni-border)]"
                    aria-hidden="true"
                  />
                )}
                {step.completed ? (
                  <CheckCircle2 className="h-6 w-6 shrink-0 text-[var(--omni-ready)] bg-white relative z-10" />
                ) : (
                  <span
                    className="h-6 w-6 rounded-full border-2 border-[#CBD5E1] bg-white shrink-0 relative z-10"
                    aria-hidden="true"
                  />
                )}
                {step.to ? (
                  <button
                    type="button"
                    className="text-start text-[14.5px] font-medium text-[var(--omni-primary)] hover:underline cursor-pointer"
                    onClick={() => navigateIfAvailable(step.to)}
                  >
                    {step.label}
                  </button>
                ) : (
                  <span className="text-[14.5px] font-medium text-[var(--omni-text-secondary)]">
                    {step.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </OmniCard>

        <div className="lg:col-span-6 space-y-5">
          <OmniCard data-testid="home-channels-card">
            <h2 className="text-[18px] font-semibold text-[var(--omni-text-primary)] mb-4">
              {t('home.channelsTitle')}
            </h2>

            <div className="overflow-x-auto rounded-[8px] border border-[var(--omni-border)]">
              <table className="w-full text-start border-collapse">
                <thead>
                  <tr className="bg-[var(--omni-table-header-bg)] text-[13px] font-semibold text-[var(--omni-text-secondary)]">
                    <th className="px-4 py-3 text-start">{t('home.channelTypeCol')}</th>
                    <th className="px-4 py-3 text-start">{t('home.channelStatusCol')}</th>
                    <th className="px-4 py-3 text-end">{t('home.channelConfigCol')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--omni-border)] bg-white text-[14px]">
                  {channelRows.map((ch) => (
                    <tr key={ch.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5 font-medium text-[var(--omni-text-primary)]">
                        <span className="inline-flex items-center gap-2.5">
                          <ch.Icon className={clsx('h-4 w-4 shrink-0', ch.iconColor)} />
                          <span>{ch.name}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-[var(--omni-text-secondary)]">{ch.status}</td>
                      <td className="px-4 py-3.5 text-end">
                        {role === 'admin' ? (
                          <button
                            type="button"
                            className="font-medium text-[var(--omni-primary)] hover:underline cursor-pointer"
                            onClick={() => navigateIfAvailable(ch.to)}
                          >
                            {t('home.setupAction')}
                          </button>
                        ) : (
                          <span className="text-xs text-[var(--omni-text-muted)]">
                            {t('home.notConfigured')}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </OmniCard>

          <OmniCard data-testid="home-current-plan-card">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Shield className="h-5 w-5 text-[var(--omni-primary)]" />
                <h2 className="text-[17px] font-semibold text-[var(--omni-text-primary)]">
                  {t('home.currentPlanTitle')}
                </h2>
              </div>
              <OmniBadge tone="teal">{t('home.selfHostedBadge')}</OmniBadge>
            </div>
            <p className="mt-2.5 text-[14px] text-[var(--omni-text-secondary)]">
              {t('home.currentPlanEmptyNote', {
                workspace: activeWorkspace?.name ?? t('app.name'),
              })}
            </p>
          </OmniCard>
        </div>

        <OmniCard data-testid="home-team-members-card" className="lg:col-span-3">
          <h2 className="text-[18px] font-semibold text-[var(--omni-text-primary)] mb-4">
            {t('home.teamMembersTitle')}
          </h2>

          <ul className="divide-y divide-[var(--omni-border)]">
            {user && (
              <li className="py-3 first:pt-0 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[14.5px] font-medium text-[var(--omni-text-primary)] truncate">
                    {user.name}
                  </p>
                  <p className="text-[12.5px] text-[var(--omni-text-secondary)]">
                    {t(`roles.${role}`)}
                  </p>
                </div>
                <OmniBadge tone="success">{t('home.memberActive')}</OmniBadge>
              </li>
            )}
          </ul>

          <p className="mt-4 pt-3 border-t border-[var(--omni-border)] text-[12.5px] text-[var(--omni-text-secondary)] leading-relaxed">
            {t('home.teamMembersEmptyHint')}
          </p>
        </OmniCard>
      </div>
    </div>
  );
}
