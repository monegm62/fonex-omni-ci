import { NAV_SECTIONS } from '@/app/navigation';

export function isFullBleedPath(pathname: string): boolean {
  return pathname.startsWith('/service-desk/inbox') || /^\/setup\/automation\/flows\/\d+\/canvas$/.test(pathname);
}

export function getHelpKeyForPath(pathname: string): string {
  if (pathname.startsWith('/workspaces')) return 'help.workspaces';
  if (pathname === '/home' || pathname === '/') return 'help.home';
  if (pathname.startsWith('/setup/channels')) return 'help.channels';
  if (pathname.startsWith('/setup/language')) return 'help.languageSettings';
  if (pathname.startsWith('/supervisor/realtime-monitor')) return 'help.realtimeMonitor';
  if (pathname.startsWith('/supervisor/workgroups')) return 'help.workgroups';
  if (pathname.startsWith('/setup/livechat-settings')) return 'help.livechatSettings';
  if (pathname.startsWith('/service-desk/inbox')) return 'help.unifiedInbox';
  if (pathname.startsWith('/service-desk/ticketing')) return 'help.ticketing';
  if (pathname.startsWith('/service-desk/contacts')) return 'help.contacts';
  if (pathname.startsWith('/service-desk/faq')) return 'help.faq';
  if (pathname.startsWith('/setup/custom-fields')) return 'help.customFields';
  if (/^\/agentic-ai\/agents\/[^/]+\/test$/.test(pathname)) return 'help.testConsole';
  if (pathname.startsWith('/agentic-ai/analytics')) return 'help.aiAnalytics';
  if (pathname.startsWith('/agentic-ai/agents')) return 'help.agents';
  if (pathname.startsWith('/agentic-ai/skills')) return 'help.skills';
  if (pathname.startsWith('/agentic-ai/knowledge-base')) return 'help.knowledgeBase';
  if (pathname.startsWith('/agentic-ai/mcps')) return 'help.mcps';
  if (pathname.startsWith('/agentic-ai/channels')) return 'help.aiChannels';
  if (pathname.startsWith('/agentic-ai/custom-tools')) return 'help.customTools';
  if (pathname.startsWith('/account-settings')) return 'help.accountSettings';
  if (pathname.startsWith('/system-health')) return 'help.systemHealth';

  for (const section of NAV_SECTIONS) {
    for (const child of section.children ?? []) {
      if (pathname === child.to || pathname.startsWith(`${child.to}/`)) {
        return child.helpKey ?? 'help.default';
      }
    }
  }
  return 'help.default';
}
