/** Mocked omni-core, AI and omni-flows APIs for the flow editor specs. The draft is kept as a server would. */
import type { Page } from '@playwright/test';

const NOW = '2026-12-22T09:00:00Z';
const list = (items: unknown[]) => ({ items, total: items.length, page: 1, per_page: 100 });

export const TYPES = [
  'user_input', 'text', 'random_text', 'condition', 'action', 'api', 'fire', 'set_variable', 'set_timer', 'cancel_timer',
  'initialize_conversation', 'resume_flow', 'grouped', 'start_typing', 'end_typing', 'trigger_agent', 'carousel',
  'dynamic_carousel', 'quick_replies', 'dynamic_quick_reply', 'interactive_list', 'dynamic_interactive_list',
  'interactive_button', 'note',
];

export interface Server {
  draft: unknown;
  revision: number;
  saves: unknown[];
}

export async function seedEditor(page: Page, draft: unknown = {}, locale: 'en' | 'ar' = 'en'): Promise<Server> {
  const server: Server = { draft, revision: 1, saves: [] };
  await page.addInitScript((lang) => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('omni.locale', lang);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-demo', email: 'demo@demo.local', name: 'Demo User' },
      }),
    );
  }, locale);

  await page.route('**/api/omni/v1/**', (route) => {
    if (!route.request().url().includes('/me')) return route.fulfill({ json: {} });
    const workspace = { id: 1, name: 'Acme Demo', logo_url: null, website: null, default_locale: locale, timezone: 'UTC' };
    return route.fulfill({
      json: {
        user: { id: 1, chatwoot_user_id: 1, name: 'Demo User', email: 'demo@demo.local', initials: 'DU', role: 'admin', preferred_locale: locale },
        role: 'admin',
        permissions: { home: true, setup: true },
        active_workspace: workspace,
        workspaces: [{ ...workspace, role: 'admin' }],
        branding: {
          product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296',
          logo_url: null, workspace_logo_url: null, workspace_website: null,
        },
      },
    });
  });
  await page.route('**/ai/v1/**', (route) => route.fulfill({ json: list([{ id: 4, name: 'Sales Assistant' }]) }));

  await page.route('**/flows/v1/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/flows/v1', '');
    const flow = {
      id: 11, category_id: 1, name: 'Welcome Flow', type: 'whatsapp', version_label: '1.0', active: false,
      created_at: NOW, draft_revision: server.revision, draft: server.draft,
    };
    if (path === '/platforms/whatsapp/steps') return route.fulfill({ json: { items: TYPES.map((type) => ({ type })) } });
    if (path === '/flows') return route.fulfill({ json: list([flow]) });
    if (path === '/flows/11/draft') {
      const body = request.postDataJSON() as { draft_revision: number; draft: unknown };
      if (body.draft_revision !== server.revision) return route.fulfill({ status: 409, json: { error: 'conflict' } });
      server.saves.push(body.draft);
      server.draft = body.draft;
      server.revision += 1;
      return route.fulfill({ json: { ...flow, draft_revision: server.revision, draft: server.draft } });
    }
    if (path === '/flows/11') return route.fulfill({ json: flow });
    return route.fulfill({ json: list([]) });
  });
  return server;
}
