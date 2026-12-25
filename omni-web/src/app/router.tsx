import { lazy, Suspense, type ReactElement } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { ReportsLoadingFallback } from '@/modules/reports/ReportsLoadingFallback';
import { OmniAppShell } from '@/layouts/OmniAppShell';
import { OmniTopbarOnlyLayout } from '@/layouts/OmniTopbarOnlyLayout';
import { LandingRedirect, RequireRole } from '@/app/RequireRole';
import { LoginView } from '@/modules/auth/LoginView';
import { AuthCallbackView } from '@/modules/auth/AuthCallbackView';
import { AccessDeniedView } from '@/modules/auth/AccessDeniedView';
import { HomeView } from '@/modules/home/HomeView';
import { WorkspacesHubView } from '@/modules/workspaces/WorkspacesHubView';
import { MyInvitationsView } from '@/modules/workspaces/MyInvitationsView';
import { InvitationLinkView } from '@/modules/workspaces/InvitationLinkView';
import { SystemHealthView } from '@/modules/system-health/SystemHealthView';
import { AccountSettingsView } from '@/modules/account/AccountSettingsView';
import { ModuleDirectoryView } from '@/modules/directory/ModuleDirectoryView';
import { ChannelsListView } from '@/modules/channels/ChannelsListView';
import { ChannelCreateView } from '@/modules/channels/ChannelCreateView';
import { ChannelEditView } from '@/modules/channels/ChannelEditView';
import { WebchatPreviewView } from '@/modules/channels/WebchatPreviewView';
import { LanguageSettingsView } from '@/modules/language/LanguageSettingsView';
import { WorkgroupsListView } from '@/modules/workgroups/WorkgroupsListView';
import { WorkgroupWizardView } from '@/modules/workgroups/WorkgroupWizardView';
import { LivechatSettingsView } from '@/modules/livechat/LivechatSettingsView';
import { UnifiedInboxView } from '@/modules/inbox/UnifiedInboxView';
import { MacrosView } from '@/modules/inbox/macros/MacrosView';
import { CommentRulesView } from '@/modules/commentRules/CommentRulesView';
import { StoreMessagesView } from '@/modules/storeMessages/StoreMessagesView';
import { RealtimeMonitorView } from '@/modules/monitor/RealtimeMonitorView';
import { TicketsListView } from '@/modules/tickets/TicketsListView';
import { TicketFormView } from '@/modules/tickets/TicketFormView';
import { CampaignCreateView } from '@/modules/campaigns/CampaignCreateView';
import { CampaignDetailView } from '@/modules/campaigns/CampaignDetailView';
import { CampaignsListView } from '@/modules/campaigns/CampaignsListView';
import { ContactsListView } from '@/modules/contacts/ContactsListView';
import { ContactDetailView } from '@/modules/contacts/ContactDetailView';
import { FaqListView } from '@/modules/faq/FaqListView';
import { HelpCenterView } from '@/modules/help-center/HelpCenterView';
import { CustomFieldsTemplatesView } from '@/modules/custom-fields/CustomFieldsTemplatesView';
import { OrganizationUsersView } from '@/modules/organization/OrganizationUsersView';
import { InvitationsView } from '@/modules/organization/InvitationsView';
import { AuditLogView } from '@/modules/organization/AuditLogView';
import { BusinessInfoView } from '@/modules/organization/BusinessInfoView';
import { CapacitySettingsView } from '@/modules/organization/CapacitySettingsView';
import { PublicApiView } from '@/modules/publicApi/PublicApiView';
import { SlaSettingsView } from '@/modules/sla/SlaSettingsView';
import { WorkgroupHoursView } from '@/modules/organization/WorkgroupHoursView';
import { StudioCenterView } from '@/modules/automation-studio/StudioCenterView';
import { AllFlowsView } from '@/modules/automation-studio/AllFlowsView';
import { FlowDetailsView } from '@/modules/automation-studio/FlowDetailsView';
import { ProfileSettingsView } from '@/modules/automation-studio/ProfileSettingsView';
import { TableDataView } from '@/modules/automation-studio/TableDataView';

// The canvas library is only downloaded when a flow is opened on it.
const LazyFlowEditorView = lazy(() =>
  import('@/modules/automation-studio/editor/FlowEditorView').then((m) => ({ default: m.FlowEditorView }))
);
const LazyFunctionsListView = lazy(() =>
  import('@/modules/automation-studio/functions/FunctionsListView').then((m) => ({ default: m.FunctionsListView }))
);
const LazyFlowsAuditView = lazy(() =>
  import('@/modules/automation-studio/observe/FlowsAuditView').then((m) => ({ default: m.FlowsAuditView }))
);
const LazyFunctionFormView = lazy(() =>
  import('@/modules/automation-studio/functions/FunctionFormView').then((m) => ({ default: m.FunctionFormView }))
);
const LazyReportsRoutes = lazy(() => import('@/modules/reports/ReportsRoutes'));
const LazyAgentsListView = lazy(() =>
  import('@/modules/agentic-ai/AgentsListView').then((m) => ({ default: m.AgentsListView }))
);
const LazyAgentFormView = lazy(() =>
  import('@/modules/agentic-ai/AgentFormView').then((m) => ({ default: m.AgentFormView }))
);
const LazyAgentTestConsoleView = lazy(() =>
  import('@/modules/agentic-ai/AgentTestConsoleView').then((m) => ({
    default: m.AgentTestConsoleView,
  }))
);
const LazySkillsListView = lazy(() =>
  import('@/modules/agentic-ai/SkillsListView').then((m) => ({ default: m.SkillsListView }))
);
const LazySkillFormView = lazy(() =>
  import('@/modules/agentic-ai/SkillFormView').then((m) => ({ default: m.SkillFormView }))
);
const LazyKnowledgeBaseListView = lazy(() =>
  import('@/modules/agentic-ai/KnowledgeBaseListView').then((m) => ({ default: m.KnowledgeBaseListView }))
);
const LazyNewSourceView = lazy(() =>
  import('@/modules/agentic-ai/NewSourceView').then((m) => ({ default: m.NewSourceView }))
);
const LazyNewStoreSourceView = lazy(() =>
  import('@/modules/agentic-ai/NewStoreSourceView').then((m) => ({ default: m.NewStoreSourceView }))
);
const LazyNewWebsiteSourceView = lazy(() =>
  import('@/modules/agentic-ai/NewWebsiteSourceView').then((m) => ({
    default: m.NewWebsiteSourceView,
  }))
);
const LazyCustomToolsListView = lazy(() =>
  import('@/modules/agentic-ai/CustomToolsListView').then((m) => ({ default: m.CustomToolsListView }))
);
const LazyCustomToolFormView = lazy(() =>
  import('@/modules/agentic-ai/CustomToolFormView').then((m) => ({ default: m.CustomToolFormView }))
);
const LazyAiChannelsView = lazy(() =>
  import('@/modules/agentic-ai/AiChannelsView').then((m) => ({ default: m.AiChannelsView }))
);
const LazyMcpsListView = lazy(() =>
  import('@/modules/agentic-ai/McpsListView').then((m) => ({ default: m.McpsListView }))
);
const LazyMcpServerView = lazy(() =>
  import('@/modules/agentic-ai/McpServerView').then((m) => ({ default: m.McpServerView }))
);
const LazyMcpServerFormView = lazy(() =>
  import('@/modules/agentic-ai/McpServerFormView').then((m) => ({ default: m.McpServerFormView }))
);
const LazyAiAnalyticsView = lazy(() =>
  import('@/modules/agentic-ai/AiAnalyticsView').then((m) => ({ default: m.AiAnalyticsView }))
);
const LazySourceManageView = lazy(() =>
  import('@/modules/agentic-ai/SourceManageView').then((m) => ({ default: m.SourceManageView }))
);
const LazyEvaluationsListView = lazy(() =>
  import('@/modules/evaluations/EvaluationsListView').then((m) => ({
    default: m.EvaluationsListView,
  }))
);
const LazyEvaluationDetailView = lazy(() =>
  import('@/modules/evaluations/EvaluationDetailView').then((m) => ({
    default: m.EvaluationDetailView,
  }))
);

/**
 * Agentic AI screens (Phase 7): admin only, loaded on first visit. Keyed by route so
 * "new" → ":id" after a create mounts a fresh form instead of reusing the old one.
 */
function agenticAiRoute(path: string, element: ReactElement): RouteObject {
  return {
    path,
    element: (
      <RequireRole key={path} min="admin">
        <Suspense fallback={<ReportsLoadingFallback />}>{element}</Suspense>
      </RequireRole>
    ),
  };
}

/** AI Analytics is supervisor+ (unlike the admin-only Agentic AI screens). */
function agenticAiSupervisorRoute(path: string, element: ReactElement): RouteObject {
  return {
    path,
    element: (
      <RequireRole key={path} min="supervisor">
        <Suspense fallback={<ReportsLoadingFallback />}>{element}</Suspense>
      </RequireRole>
    ),
  };
}
import { arePhasePlaceholdersEnabled } from '@/app/featureFlags';
import { NAV_SECTIONS, ROLE_RANK, type OmniRole } from '@/app/navigation';

export interface ModulePlaceholderMeta {
  path: string;
  id: string;
  minRole: OmniRole;
  parentLabelKey: string;
  labelKey: string;
  targetPhase: number;
  helpKey: string;
}

export function buildModulePlaceholderMetas(
  placeholdersEnabled: boolean = arePhasePlaceholdersEnabled()
): ModulePlaceholderMeta[] {
  if (!placeholdersEnabled) return [];

  const byPath = new Map<string, ModulePlaceholderMeta>();
  for (const section of NAV_SECTIONS) {
    if (!section.children) continue;
    for (const child of section.children) {
      if (child.implemented) continue;
      const normalizedPath = child.to.replace(/^\//, '');
      const existing = byPath.get(normalizedPath);
      if (existing) {
        const effectiveRole =
          ROLE_RANK[child.minRole] < ROLE_RANK[existing.minRole] ? child.minRole : existing.minRole;
        const prefersCurrentSection = child.to.startsWith(`/${section.id}/`);
        byPath.set(normalizedPath, {
          ...existing,
          minRole: effectiveRole,
          ...(prefersCurrentSection
            ? { parentLabelKey: section.labelKey, labelKey: child.labelKey }
            : {}),
        });
        continue;
      }

      byPath.set(normalizedPath, {
        path: normalizedPath,
        id: child.id,
        minRole: child.minRole,
        parentLabelKey: section.labelKey,
        labelKey: child.labelKey,
        targetPhase: child.targetPhase,
        helpKey: child.helpKey ?? 'help.default',
      });
    }
  }
  return Array.from(byPath.values());
}

export function buildRoutes(
  placeholdersEnabled: boolean = arePhasePlaceholdersEnabled()
): RouteObject[] {
  const placeholderRoutes: RouteObject[] = buildModulePlaceholderMetas(placeholdersEnabled).map(
    (meta) => ({
      path: meta.path,
      element: (
        <RequireRole min={meta.minRole}>
          <ModuleDirectoryView
            parentLabelKey={meta.parentLabelKey}
            labelKey={meta.labelKey}
            targetPhase={meta.targetPhase}
          />
        </RequireRole>
      ),
    })
  );

  return [
    {
      path: '/auth/login',
      element: <LoginView />,
    },
    {
      path: '/auth/callback',
      element: <AuthCallbackView />,
    },
    {
      path: '/invitation',
      element: <InvitationLinkView />,
    },
    {
      path: '/setup/channels/:id/preview',
      element: (
        <RequireRole min="admin">
          <WebchatPreviewView />
        </RequireRole>
      ),
    },
    {
      path: '/workspaces',
      element: (
        <RequireRole>
          <OmniTopbarOnlyLayout />
        </RequireRole>
      ),
      children: [
        {
          index: true,
          element: <WorkspacesHubView />,
        },
        {
          path: 'invitations',
          element: <MyInvitationsView />,
        },
      ],
    },
    {
      path: '/',
      element: (
        <RequireRole min="collaborator">
          <OmniAppShell />
        </RequireRole>
      ),
      children: [
        { index: true, element: <LandingRedirect /> },
        {
          path: 'home',
          element: (
            <RequireRole min="agent">
              <HomeView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/channels',
          element: (
            <RequireRole min="admin">
              <ChannelsListView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/channels/new/:kind',
          element: (
            <RequireRole min="admin">
              <ChannelCreateView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/channels/:id/edit',
          element: (
            <RequireRole min="admin">
              <ChannelEditView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/campaigns',
          element: (
            <RequireRole min="admin">
              <CampaignsListView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/campaigns/new',
          element: (
            <RequireRole min="admin">
              <CampaignCreateView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/campaigns/:id',
          element: (
            <RequireRole min="admin">
              <CampaignDetailView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/auto-private-replies',
          element: (
            <RequireRole min="admin">
              <CommentRulesView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/store-messages',
          element: (
            <RequireRole min="admin">
              <StoreMessagesView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/language',
          element: (
            <RequireRole min="admin">
              <LanguageSettingsView />
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/realtime-monitor',
          element: (
            <RequireRole min="supervisor">
              <RealtimeMonitorView />
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/workgroups',
          element: (
            <RequireRole min="supervisor">
              <WorkgroupsListView />
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/workgroups/new',
          element: (
            <RequireRole min="supervisor">
              <WorkgroupWizardView />
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/workgroups/:id/edit',
          element: (
            <RequireRole min="supervisor">
              <WorkgroupWizardView />
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/reports/*',
          element: (
            <RequireRole min="supervisor">
              <Suspense fallback={<ReportsLoadingFallback />}>
                <LazyReportsRoutes />
              </Suspense>
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/macros',
          element: (
            <RequireRole min="supervisor">
              <MacrosView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/livechat-settings',
          element: (
            <RequireRole min="supervisor">
              <LivechatSettingsView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/inbox',
          element: (
            <RequireRole min="collaborator">
              <UnifiedInboxView inboxMode="live" />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/inbox/investigate',
          element: (
            <RequireRole min="supervisor">
              <UnifiedInboxView inboxMode="investigate" />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/inbox/ai-desktop',
          element: (
            <RequireRole min="agent">
              <UnifiedInboxView inboxMode="ai_desktop" />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/ticketing',
          element: (
            <RequireRole min="collaborator">
              <TicketsListView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/ticketing/new',
          element: (
            <RequireRole min="collaborator">
              <TicketFormView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/ticketing/:id',
          element: (
            <RequireRole min="collaborator">
              <TicketFormView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/contacts',
          element: (
            <RequireRole min="collaborator">
              <ContactsListView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/contacts/:id',
          element: (
            <RequireRole min="collaborator">
              <ContactDetailView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/help-center',
          element: (
            <RequireRole min="agent">
              <HelpCenterView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/faq',
          element: (
            <RequireRole min="agent">
              <FaqListView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/evaluations',
          element: (
            <RequireRole min="agent">
              <Suspense fallback={<ReportsLoadingFallback />}>
                <LazyEvaluationsListView />
              </Suspense>
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/evaluations/:id',
          element: (
            <RequireRole min="agent">
              <Suspense fallback={<ReportsLoadingFallback />}>
                <LazyEvaluationDetailView />
              </Suspense>
            </RequireRole>
          ),
        },
        {
          path: 'setup/custom-fields',
          element: (
            <RequireRole min="admin">
              <CustomFieldsTemplatesView />
            </RequireRole>
          ),
        },
        agenticAiSupervisorRoute('agentic-ai/analytics', <LazyAiAnalyticsView />),
        agenticAiRoute('agentic-ai/agents', <LazyAgentsListView />),
        agenticAiRoute('agentic-ai/agents/new', <LazyAgentFormView />),
        agenticAiRoute('agentic-ai/agents/:id', <LazyAgentFormView />),
        agenticAiRoute('agentic-ai/agents/:id/test', <LazyAgentTestConsoleView />),
        agenticAiRoute('agentic-ai/skills', <LazySkillsListView />),
        agenticAiRoute('agentic-ai/skills/new', <LazySkillFormView />),
        agenticAiRoute('agentic-ai/skills/:id', <LazySkillFormView />),
        agenticAiRoute('agentic-ai/knowledge-base', <LazyKnowledgeBaseListView />),
        agenticAiRoute('agentic-ai/knowledge-base/new', <LazyNewSourceView />),
        agenticAiRoute('agentic-ai/knowledge-base/new/shopify', <LazyNewStoreSourceView kind="shopify" />),
        agenticAiRoute('agentic-ai/knowledge-base/new/magento', <LazyNewStoreSourceView kind="magento" />),
        agenticAiRoute('agentic-ai/knowledge-base/new/website', <LazyNewWebsiteSourceView />),
        agenticAiRoute('agentic-ai/knowledge-base/:id', <LazySourceManageView />),
        agenticAiRoute('agentic-ai/mcps', <LazyMcpsListView />),
        agenticAiRoute('agentic-ai/channels', <LazyAiChannelsView />),
        agenticAiRoute('agentic-ai/custom-tools', <LazyCustomToolsListView />),
        agenticAiRoute('agentic-ai/custom-tools/new', <LazyCustomToolFormView />),
        agenticAiRoute('agentic-ai/custom-tools/:id', <LazyCustomToolFormView />),
        agenticAiRoute('agentic-ai/mcps/new', <LazyMcpServerFormView />),
        agenticAiRoute('agentic-ai/mcps/:id', <LazyMcpServerView />),
        agenticAiRoute('agentic-ai/mcps/:id/edit', <LazyMcpServerFormView />),
        {
          path: 'setup/automation',
          element: (
            <RequireRole min="supervisor">
              <StudioCenterView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/automation/flows',
          element: (
            <RequireRole min="supervisor">
              <AllFlowsView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/automation/flows/:id',
          element: (
            <RequireRole min="supervisor">
              <FlowDetailsView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/automation/flows/:id/canvas',
          element: (
            <RequireRole min="supervisor">
              <Suspense fallback={<ReportsLoadingFallback />}>
                <LazyFlowEditorView />
              </Suspense>
            </RequireRole>
          ),
        },
        {
          path: 'setup/automation/flows/:id/tables/:tableKey',
          element: (
            <RequireRole min="supervisor">
              <TableDataView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/automation/flows-audit',
          element: (
            <RequireRole min="supervisor">
              <Suspense fallback={<ReportsLoadingFallback />}>
                <LazyFlowsAuditView />
              </Suspense>
            </RequireRole>
          ),
        },
        ...['setup/automation/functions', 'setup/automation/functions/new', 'setup/automation/functions/:id'].map((path) => ({
          path,
          element: (
            <RequireRole min="admin">
              <Suspense fallback={<ReportsLoadingFallback />}>
                {path.endsWith('functions') ? <LazyFunctionsListView /> : <LazyFunctionFormView />}
              </Suspense>
            </RequireRole>
          ),
        })),
        {
          path: 'setup/automation/profile-settings',
          element: (
            <RequireRole min="admin">
              <ProfileSettingsView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/api',
          element: (
            <RequireRole min="admin">
              <PublicApiView />
            </RequireRole>
          ),
        },
        {
          path: 'setup/sla',
          element: (
            <RequireRole min="admin">
              <SlaSettingsView />
            </RequireRole>
          ),
        },
        {
          path: 'organization/users',
          element: (
            <RequireRole min="admin">
              <OrganizationUsersView />
            </RequireRole>
          ),
        },
        {
          path: 'organization/users/invitations',
          element: (
            <RequireRole min="admin">
              <InvitationsView />
            </RequireRole>
          ),
        },
        {
          path: 'organization/capacity',
          element: (
            <RequireRole min="admin">
              <CapacitySettingsView />
            </RequireRole>
          ),
        },
        {
          path: 'organization/business-info',
          element: (
            <RequireRole min="admin">
              <BusinessInfoView />
            </RequireRole>
          ),
        },
        {
          path: 'organization/audit-log',
          element: (
            <RequireRole min="admin">
              <AuditLogView />
            </RequireRole>
          ),
        },
        {
          path: 'supervisor/workgroups/:id/hours',
          element: (
            <RequireRole min="supervisor">
              <WorkgroupHoursView />
            </RequireRole>
          ),
        },
        {
          path: 'account-settings',
          element: (
            <RequireRole min="agent">
              <AccountSettingsView />
            </RequireRole>
          ),
        },
        {
          path: 'system-health',
          element: (
            <RequireRole min="collaborator">
              <SystemHealthView />
            </RequireRole>
          ),
        },
        {
          path: 'access-denied',
          element: (
            <RequireRole>
              <AccessDeniedView />
            </RequireRole>
          ),
        },
        ...placeholderRoutes,
      ],
    },
    {
      path: '*',
      element: <Navigate to="/" replace />,
    },
  ];
}

export function createOmniRouter(base?: string, placeholdersEnabled?: boolean) {
  const rawBase = base ?? import.meta.env.BASE_URL ?? '/app/';
  const basename = rawBase === '/' ? '/' : rawBase.replace(/\/+$/, '');
  return createBrowserRouter(buildRoutes(placeholdersEnabled), { basename });
}
