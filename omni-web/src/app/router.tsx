import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { createBrowserRouter, matchRoutes, Navigate, type RouteObject } from 'react-router';
import { OmniAppShell } from '@/layouts/OmniAppShell';
import { OmniTopbarOnlyLayout } from '@/layouts/OmniTopbarOnlyLayout';
import { CrashScreen } from '@/app/CrashScreen';
import { LandingRedirect, RequireRole } from '@/app/RequireRole';
import { screen } from '@/app/screen';
import { AccessDeniedView } from '@/modules/auth/AccessDeniedView';

const LoginView = screen(() => import('@/modules/auth/LoginView'), 'LoginView');
const AuthCallbackView = screen(() => import('@/modules/auth/AuthCallbackView'), 'AuthCallbackView');
const ModuleDirectoryView = screen(() => import('@/modules/directory/ModuleDirectoryView'), 'ModuleDirectoryView');
const HomeView = screen(() => import('@/modules/home/HomeView'), 'HomeView');
const WorkspacesHubView = screen(() => import('@/modules/workspaces/WorkspacesHubView'), 'WorkspacesHubView');
const MyInvitationsView = screen(() => import('@/modules/workspaces/MyInvitationsView'), 'MyInvitationsView');
const InvitationLinkView = screen(() => import('@/modules/workspaces/InvitationLinkView'), 'InvitationLinkView');
const SystemHealthView = screen(() => import('@/modules/system-health/SystemHealthView'), 'SystemHealthView');
const AccountSettingsView = screen(() => import('@/modules/account/AccountSettingsView'), 'AccountSettingsView');
const ChannelsListView = screen(() => import('@/modules/channels/ChannelsListView'), 'ChannelsListView');
const ChannelCreateView = screen(() => import('@/modules/channels/ChannelCreateView'), 'ChannelCreateView');
const ChannelEditView = screen(() => import('@/modules/channels/ChannelEditView'), 'ChannelEditView');
const WebchatPreviewView = screen(() => import('@/modules/channels/WebchatPreviewView'), 'WebchatPreviewView');
const LanguageSettingsView = screen(() => import('@/modules/language/LanguageSettingsView'), 'LanguageSettingsView');
const WorkgroupsListView = screen(() => import('@/modules/workgroups/WorkgroupsListView'), 'WorkgroupsListView');
const WorkgroupWizardView = screen(() => import('@/modules/workgroups/WorkgroupWizardView'), 'WorkgroupWizardView');
const LivechatSettingsView = screen(() => import('@/modules/livechat/LivechatSettingsView'), 'LivechatSettingsView');
const UnifiedInboxView = screen(() => import('@/modules/inbox/UnifiedInboxView'), 'UnifiedInboxView');
const MacrosView = screen(() => import('@/modules/inbox/macros/MacrosView'), 'MacrosView');
const CommentRulesView = screen(() => import('@/modules/commentRules/CommentRulesView'), 'CommentRulesView');
const StoreMessagesView = screen(() => import('@/modules/storeMessages/StoreMessagesView'), 'StoreMessagesView');
const RealtimeMonitorView = screen(() => import('@/modules/monitor/RealtimeMonitorView'), 'RealtimeMonitorView');
const TicketsListView = screen(() => import('@/modules/tickets/TicketsListView'), 'TicketsListView');
const TicketFormView = screen(() => import('@/modules/tickets/TicketFormView'), 'TicketFormView');
const CampaignCreateView = screen(() => import('@/modules/campaigns/CampaignCreateView'), 'CampaignCreateView');
const CampaignDetailView = screen(() => import('@/modules/campaigns/CampaignDetailView'), 'CampaignDetailView');
const CampaignsListView = screen(() => import('@/modules/campaigns/CampaignsListView'), 'CampaignsListView');
const ContactsListView = screen(() => import('@/modules/contacts/ContactsListView'), 'ContactsListView');
const ContactDetailView = screen(() => import('@/modules/contacts/ContactDetailView'), 'ContactDetailView');
const FaqListView = screen(() => import('@/modules/faq/FaqListView'), 'FaqListView');
const HelpCenterView = screen(() => import('@/modules/help-center/HelpCenterView'), 'HelpCenterView');
const CustomFieldsTemplatesView = screen(() => import('@/modules/custom-fields/CustomFieldsTemplatesView'), 'CustomFieldsTemplatesView');
const OrganizationUsersView = screen(() => import('@/modules/organization/OrganizationUsersView'), 'OrganizationUsersView');
const InvitationsView = screen(() => import('@/modules/organization/InvitationsView'), 'InvitationsView');
const MailServerView = screen(() => import('@/modules/organization/MailServerView'), 'MailServerView');
const AuditLogView = screen(() => import('@/modules/organization/AuditLogView'), 'AuditLogView');
const PrivacyView = screen(() => import('@/modules/privacy/PrivacyView'), 'PrivacyView');
const BusinessInfoView = screen(() => import('@/modules/organization/BusinessInfoView'), 'BusinessInfoView');
const CapacitySettingsView = screen(() => import('@/modules/organization/CapacitySettingsView'), 'CapacitySettingsView');
const PublicApiView = screen(() => import('@/modules/publicApi/PublicApiView'), 'PublicApiView');
const SlaSettingsView = screen(() => import('@/modules/sla/SlaSettingsView'), 'SlaSettingsView');
const WorkgroupHoursView = screen(() => import('@/modules/organization/WorkgroupHoursView'), 'WorkgroupHoursView');
const StudioCenterView = screen(() => import('@/modules/automation-studio/StudioCenterView'), 'StudioCenterView');
const AllFlowsView = screen(() => import('@/modules/automation-studio/AllFlowsView'), 'AllFlowsView');
const FlowDetailsView = screen(() => import('@/modules/automation-studio/FlowDetailsView'), 'FlowDetailsView');
const ProfileSettingsView = screen(() => import('@/modules/automation-studio/ProfileSettingsView'), 'ProfileSettingsView');
const TableDataView = screen(() => import('@/modules/automation-studio/TableDataView'), 'TableDataView');
// The canvas library is only downloaded when a flow is opened on it.
const FlowEditorView = screen(() => import('@/modules/automation-studio/editor/FlowEditorView'), 'FlowEditorView');
const FunctionsListView = screen(() => import('@/modules/automation-studio/functions/FunctionsListView'), 'FunctionsListView');
const FlowsAuditView = screen(() => import('@/modules/automation-studio/observe/FlowsAuditView'), 'FlowsAuditView');
const FunctionFormView = screen(() => import('@/modules/automation-studio/functions/FunctionFormView'), 'FunctionFormView');
const AgentsListView = screen(() => import('@/modules/agentic-ai/AgentsListView'), 'AgentsListView');
const AgentFormView = screen(() => import('@/modules/agentic-ai/AgentFormView'), 'AgentFormView');
const AgentTestConsoleView = screen(() => import('@/modules/agentic-ai/AgentTestConsoleView'), 'AgentTestConsoleView');
const SkillsListView = screen(() => import('@/modules/agentic-ai/SkillsListView'), 'SkillsListView');
const SkillFormView = screen(() => import('@/modules/agentic-ai/SkillFormView'), 'SkillFormView');
const KnowledgeBaseListView = screen(() => import('@/modules/agentic-ai/KnowledgeBaseListView'), 'KnowledgeBaseListView');
const NewSourceView = screen(() => import('@/modules/agentic-ai/NewSourceView'), 'NewSourceView');
const NewStoreSourceView = screen(() => import('@/modules/agentic-ai/NewStoreSourceView'), 'NewStoreSourceView');
const NewWebsiteSourceView = screen(() => import('@/modules/agentic-ai/NewWebsiteSourceView'), 'NewWebsiteSourceView');
const CustomToolsListView = screen(() => import('@/modules/agentic-ai/CustomToolsListView'), 'CustomToolsListView');
const CustomToolFormView = screen(() => import('@/modules/agentic-ai/CustomToolFormView'), 'CustomToolFormView');
const AiChannelsView = screen(() => import('@/modules/agentic-ai/AiChannelsView'), 'AiChannelsView');
const McpsListView = screen(() => import('@/modules/agentic-ai/McpsListView'), 'McpsListView');
const McpServerView = screen(() => import('@/modules/agentic-ai/McpServerView'), 'McpServerView');
const McpServerFormView = screen(() => import('@/modules/agentic-ai/McpServerFormView'), 'McpServerFormView');
const AiAnalyticsView = screen(() => import('@/modules/agentic-ai/AiAnalyticsView'), 'AiAnalyticsView');
const SourceManageView = screen(() => import('@/modules/agentic-ai/SourceManageView'), 'SourceManageView');
const EvaluationsListView = screen(() => import('@/modules/evaluations/EvaluationsListView'), 'EvaluationsListView');
const EvaluationDetailView = screen(() => import('@/modules/evaluations/EvaluationDetailView'), 'EvaluationDetailView');
const ReportsRoutes = screen(() => import('@/modules/reports/ReportsRoutes'), 'default');

/**
 * Agentic AI screens (Phase 7): admin only. Keyed by route so
 * "new" → ":id" after a create mounts a fresh form instead of reusing the old one.
 */
function agenticAiRoute(path: string, element: ReactElement): RouteObject {
  return {
    path,
    element: (
      <RequireRole key={path} min="admin">
        {element}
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
        {element}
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

/** A screen that breaks is replaced by a short message: alone when it stands in a layout, so that the menu stays. */
export function withCrashScreen(routes: RouteObject[]): RouteObject[] {
  const errorElement = <CrashScreen />;
  return routes.map((route) =>
    route.children
      ? { ...route, errorElement, children: [{ errorElement, children: route.children }] }
      : ({ ...route, errorElement } as RouteObject)
  );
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

  return withCrashScreen([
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
        {
          path: ':workspaceId/privacy',
          element: <PrivacyView />,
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
              <ReportsRoutes />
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
              <EvaluationsListView />
            </RequireRole>
          ),
        },
        {
          path: 'service-desk/evaluations/:id',
          element: (
            <RequireRole min="agent">
              <EvaluationDetailView />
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
        agenticAiSupervisorRoute('agentic-ai/analytics', <AiAnalyticsView />),
        agenticAiRoute('agentic-ai/agents', <AgentsListView />),
        agenticAiRoute('agentic-ai/agents/new', <AgentFormView />),
        agenticAiRoute('agentic-ai/agents/:id', <AgentFormView />),
        agenticAiRoute('agentic-ai/agents/:id/test', <AgentTestConsoleView />),
        agenticAiRoute('agentic-ai/skills', <SkillsListView />),
        agenticAiRoute('agentic-ai/skills/new', <SkillFormView />),
        agenticAiRoute('agentic-ai/skills/:id', <SkillFormView />),
        agenticAiRoute('agentic-ai/knowledge-base', <KnowledgeBaseListView />),
        agenticAiRoute('agentic-ai/knowledge-base/new', <NewSourceView />),
        agenticAiRoute('agentic-ai/knowledge-base/new/shopify', <NewStoreSourceView kind="shopify" />),
        agenticAiRoute('agentic-ai/knowledge-base/new/magento', <NewStoreSourceView kind="magento" />),
        agenticAiRoute('agentic-ai/knowledge-base/new/website', <NewWebsiteSourceView />),
        agenticAiRoute('agentic-ai/knowledge-base/:id', <SourceManageView />),
        agenticAiRoute('agentic-ai/mcps', <McpsListView />),
        agenticAiRoute('agentic-ai/channels', <AiChannelsView />),
        agenticAiRoute('agentic-ai/custom-tools', <CustomToolsListView />),
        agenticAiRoute('agentic-ai/custom-tools/new', <CustomToolFormView />),
        agenticAiRoute('agentic-ai/custom-tools/:id', <CustomToolFormView />),
        agenticAiRoute('agentic-ai/mcps/new', <McpServerFormView />),
        agenticAiRoute('agentic-ai/mcps/:id', <McpServerView />),
        agenticAiRoute('agentic-ai/mcps/:id/edit', <McpServerFormView />),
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
              <FlowEditorView />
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
              <FlowsAuditView />
            </RequireRole>
          ),
        },
        ...['setup/automation/functions', 'setup/automation/functions/new', 'setup/automation/functions/:id'].map((path) => ({
          path,
          element: (
            <RequireRole min="admin">
              {path.endsWith('functions') ? <FunctionsListView /> : <FunctionFormView />}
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
          path: 'organization/privacy',
          element: (
            <RequireRole min="admin">
              <PrivacyView />
            </RequireRole>
          ),
        },
        {
          path: 'organization/email',
          element: (
            <RequireRole min="admin">
              <MailServerView />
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
  ]);
}

/** Starts the download of the screens inside an element of a route. */
function preload(node: ReactNode): void {
  if (!isValidElement<{ children?: ReactNode }>(node)) return;
  // A failure is met again, and handled, when the screen is opened.
  (node.type as { preload?: () => Promise<unknown> }).preload?.().catch(() => undefined);
  preload(node.props.children);
}

export function createOmniRouter(base?: string, placeholdersEnabled?: boolean, routes = buildRoutes(placeholdersEnabled)) {
  const rawBase = base ?? import.meta.env.BASE_URL ?? '/app/';
  const basename = rawBase === '/' ? '/' : rawBase.replace(/\/+$/, '');
  // The first screen downloads while the sign-in is still being checked.
  matchRoutes(routes, window.location, basename)?.forEach(({ route }) => preload(route.element));
  return createBrowserRouter(routes, { basename });
}
