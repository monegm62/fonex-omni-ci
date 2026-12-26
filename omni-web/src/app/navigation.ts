export type OmniRole = 'admin' | 'supervisor' | 'agent' | 'collaborator';

export interface NavChildItem {
  id: string;
  labelKey: string;
  to: string;
  minRole: OmniRole;
  targetPhase: number;
  implemented?: boolean;
  helpKey?: string;
}

export interface NavSectionItem {
  id: string;
  labelKey: string;
  icon: 'home' | 'monitor' | 'service-desk' | 'agentic-ai' | 'setup' | 'organization';
  to?: string;
  minRole: OmniRole;
  children?: NavChildItem[];
}

export const ROLE_RANK: Record<OmniRole, number> = {
  collaborator: 1,
  agent: 2,
  supervisor: 3,
  admin: 4,
};

/** A null role: the person is in no workspace. */
export function hasRole(userRole: OmniRole | null, required: OmniRole): boolean {
  return userRole !== null && ROLE_RANK[userRole] >= ROLE_RANK[required];
}

/** Where a signed-in user starts: a Collaborator has no Home page, only the inbox. */
export function landingPath(role: OmniRole | null): string {
  if (role === null) return '/workspaces';
  return role === 'collaborator' ? '/service-desk/inbox' : '/home';
}

/** The page right after a sign-in that asked for none. */
export function afterSignInPath(to: {
  role: OmniRole | null;
  invited: boolean;
  owner: boolean;
  workspaces: number;
  remembered: boolean;
}): string {
  if (to.invited) return '/workspaces/invitations';
  if (to.remembered) return landingPath(to.role);
  return to.owner || to.workspaces !== 1 ? '/workspaces' : landingPath(to.role);
}

/**
 * Exact 6-group, 24-subitem navigation tree matching spec 01 §0 and reference screens [01]-[49].
 * Note: Livechat Settings ([06]) is reachable from both Supervisor Hub and Setup, pointing to
 * a single canonical route (/setup/livechat-settings) and single component.
 */
export const NAV_SECTIONS: NavSectionItem[] = [
  {
    id: 'home',
    labelKey: 'nav.home',
    icon: 'home',
    to: '/home',
    minRole: 'agent',
  },
  {
    id: 'supervisor-hub',
    labelKey: 'nav.supervisorHub',
    icon: 'monitor',
    minRole: 'supervisor',
    children: [
      { id: 'realtime-monitor', labelKey: 'nav.realtimeMonitor', to: '/supervisor/realtime-monitor', minRole: 'supervisor', targetPhase: 4, implemented: true, helpKey: 'help.realtimeMonitor' },
      { id: 'workgroups', labelKey: 'nav.workgroups', to: '/supervisor/workgroups', minRole: 'supervisor', targetPhase: 2, implemented: true, helpKey: 'help.workgroups' },
      { id: 'reports', labelKey: 'nav.reports', to: '/supervisor/reports', minRole: 'supervisor', targetPhase: 6, implemented: true, helpKey: 'help.default' },
      { id: 'macros', labelKey: 'nav.macros', to: '/supervisor/macros', minRole: 'supervisor', targetPhase: 12, implemented: true },
      { id: 'supervisor-livechat', labelKey: 'nav.livechatSettings', to: '/setup/livechat-settings', minRole: 'supervisor', targetPhase: 2, implemented: true, helpKey: 'help.livechatSettings' },
    ],
  },
  {
    id: 'service-desk',
    labelKey: 'nav.serviceDesk',
    icon: 'service-desk',
    minRole: 'collaborator',
    children: [
      { id: 'unified-inbox', labelKey: 'nav.unifiedInbox', to: '/service-desk/inbox', minRole: 'collaborator', targetPhase: 3, implemented: true, helpKey: 'help.unifiedInbox' },
      { id: 'ticketing', labelKey: 'nav.ticketing', to: '/service-desk/ticketing', minRole: 'collaborator', targetPhase: 5, implemented: true, helpKey: 'help.ticketing' },
      { id: 'contacts', labelKey: 'nav.contacts', to: '/service-desk/contacts', minRole: 'collaborator', targetPhase: 5, implemented: true, helpKey: 'help.contacts' },
      { id: 'faq', labelKey: 'nav.faq', to: '/service-desk/faq', minRole: 'agent', targetPhase: 5, implemented: true, helpKey: 'help.faq' },
      { id: 'help-center', labelKey: 'nav.helpCenter', to: '/service-desk/help-center', minRole: 'agent', targetPhase: 12, implemented: true },
      { id: 'ai-evaluation', labelKey: 'nav.aiEvaluation', to: '/service-desk/evaluations', minRole: 'agent', targetPhase: 11, implemented: true },
    ],
  },
  {
    id: 'agentic-ai',
    labelKey: 'nav.agenticAi',
    icon: 'agentic-ai',
    // Supervisor+ for AI Analytics; the other children stay admin-only.
    minRole: 'supervisor',
    children: [
      { id: 'agents', labelKey: 'nav.agents', to: '/agentic-ai/agents', minRole: 'admin', targetPhase: 7, implemented: true, helpKey: 'help.agents' },
      { id: 'knowledge-base', labelKey: 'nav.knowledgeBase', to: '/agentic-ai/knowledge-base', minRole: 'admin', targetPhase: 7, implemented: true, helpKey: 'help.knowledgeBase' },
      { id: 'skills', labelKey: 'nav.skills', to: '/agentic-ai/skills', minRole: 'admin', targetPhase: 7, implemented: true, helpKey: 'help.skills' },
      { id: 'mcps', labelKey: 'nav.mcps', to: '/agentic-ai/mcps', minRole: 'admin', targetPhase: 7, implemented: true, helpKey: 'help.mcps' },
      { id: 'custom-tools', labelKey: 'nav.customTools', to: '/agentic-ai/custom-tools', minRole: 'admin', targetPhase: 7, implemented: true, helpKey: 'help.customTools' },
      { id: 'ai-channels', labelKey: 'nav.aiChannels', to: '/agentic-ai/channels', minRole: 'admin', targetPhase: 7, implemented: true, helpKey: 'help.aiChannels' },
      { id: 'ai-analytics', labelKey: 'nav.aiAnalytics', to: '/agentic-ai/analytics', minRole: 'supervisor', targetPhase: 7, implemented: true, helpKey: 'help.aiAnalytics' },
    ],
  },
  {
    id: 'setup',
    labelKey: 'nav.setup',
    icon: 'setup',
    // Supervisor+ for the Automation Studio; the other children stay admin-only.
    minRole: 'supervisor',
    children: [
      { id: 'setup-livechat', labelKey: 'nav.setupLivechatSettings', to: '/setup/livechat-settings', minRole: 'admin', targetPhase: 2, implemented: true, helpKey: 'help.livechatSettings' },
      { id: 'sla', labelKey: 'sla.title', to: '/setup/sla', minRole: 'admin', targetPhase: 12, implemented: true },
      { id: 'custom-fields', labelKey: 'nav.customFields', to: '/setup/custom-fields', minRole: 'admin', targetPhase: 5, implemented: true, helpKey: 'help.customFields' },
      { id: 'channels', labelKey: 'nav.channels', to: '/setup/channels', minRole: 'admin', targetPhase: 1, implemented: true, helpKey: 'help.channels' },
      { id: 'language-setting', labelKey: 'nav.languageSetting', to: '/setup/language', minRole: 'admin', targetPhase: 1, implemented: true, helpKey: 'help.languageSettings' },
      { id: 'auto-private-replies', labelKey: 'commentRules.title', to: '/setup/auto-private-replies', minRole: 'admin', targetPhase: 8, implemented: true },
      { id: 'store-messages', labelKey: 'storeMessages.title', to: '/setup/store-messages', minRole: 'admin', targetPhase: 12, implemented: true },
      { id: 'automation-studio', labelKey: 'nav.automationStudio', to: '/setup/automation', minRole: 'supervisor', targetPhase: 8, implemented: true },
      { id: 'public-api', labelKey: 'publicApi.title', to: '/setup/api', minRole: 'admin', targetPhase: 12, implemented: true },
      { id: 'campaigns', labelKey: 'nav.campaigns', to: '/setup/campaigns', minRole: 'admin', targetPhase: 9, implemented: true, helpKey: 'help.campaigns' },
    ],
  },
  {
    id: 'organization',
    labelKey: 'nav.organization',
    icon: 'organization',
    minRole: 'admin',
    children: [
      { id: 'users', labelKey: 'nav.users', to: '/organization/users', minRole: 'admin', targetPhase: 11, implemented: true },
      { id: 'capacity', labelKey: 'nav.capacity', to: '/organization/capacity', minRole: 'admin', targetPhase: 11, implemented: true },
      { id: 'subscription', labelKey: 'nav.subscription', to: '/organization/subscription', minRole: 'admin', targetPhase: 11 },
      { id: 'business-info', labelKey: 'nav.businessInfo', to: '/organization/business-info', minRole: 'admin', targetPhase: 11, implemented: true },
      { id: 'privacy', labelKey: 'privacy.title', to: '/organization/privacy', minRole: 'admin', targetPhase: 11, implemented: true },
      { id: 'email', labelKey: 'nav.email', to: '/organization/email', minRole: 'admin', targetPhase: 11, implemented: true },
      { id: 'audit-log', labelKey: 'nav.auditLog', to: '/organization/audit-log', minRole: 'admin', targetPhase: 11, implemented: true },
    ],
  },
];

export function findSectionForPath(path: string, role?: OmniRole | null): NavSectionItem | undefined {
  const candidates = role ? NAV_SECTIONS.filter((s) => hasRole(role, s.minRole)) : NAV_SECTIONS;

  for (const section of candidates) {
    if (section.to && path === section.to) return section;
  }

  const matchingSections = candidates.filter((section) =>
    section.children?.some(
      (child) =>
        // A child hidden from this role never claims the path (Setup also lists Livechat Settings).
        (!role || hasRole(role, child.minRole)) && (path === child.to || path.startsWith(`${child.to}/`))
    )
  );
  if (matchingSections.length <= 1) return matchingSections[0];

  // When a canonical route (e.g. /setup/livechat-settings) is linked from two menus,
  // prefer the section whose id matches the route prefix.
  const prefixMatch = matchingSections.find((section) => path.startsWith(`/${section.id}/`));
  return prefixMatch ?? matchingSections[0];
}
