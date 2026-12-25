import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import enLocale from '@/locales/en.json';
import arLocale from '@/locales/ar.json';
import { RequireRole } from '@/app/RequireRole';
import { AuditLogView } from '@/modules/organization/AuditLogView';
import { formatMetadataEntries, humanizeAuditAction } from '@/modules/organization/auditActions';
import { useAuthStore } from '@/stores/auth.store';

function walkRubyFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRubyFiles(full));
    else if (entry.name.endsWith('.rb')) out.push(full);
  }
  return out;
}

/** F12: extracts every audit action omni-core + omni-flows internal endpoint can write directly from server files. */
function collectServerAuditActions(): string[] {
  const coreApp = path.resolve(process.cwd(), '../chatwoot/engines/omni_core/app');
  const actions = new Set<string>();
  const actionRe = /(?:action:\s*|record_audit\(|audit!\(|log_audit\()'([a-z][a-z0-9_]*\.[a-z0-9_.]+)'/g;

  for (const file of walkRubyFiles(coreApp)) {
    const src = fs.readFileSync(file, 'utf8');
    let m: RegExpExecArray | null;
    while ((m = actionRe.exec(src)) !== null) {
      actions.add(m[1]);
    }
  }

  // Also include Omni::AuditLog::ALERTS and internal/v1/audit_logs_controller.rb ACTIONS (flows.*).
  actions.add('whatsapp.account_restricted');
  actions.add('whatsapp.account_in_review');
  actions.add('channel.health_silent');
  actions.add('channel.health_disconnected');

  const internalCtrl = path.join(coreApp, 'controllers/omni/internal/v1/audit_logs_controller.rb');
  if (fs.existsSync(internalCtrl)) {
    const src = fs.readFileSync(internalCtrl, 'utf8');
    const expand = (prefix: string, verbs: string[]) => verbs.forEach((v) => actions.add(`${prefix}.${v}`));
    if (src.includes('flows.category.')) expand('flows.category', ['created', 'updated', 'deleted', 'exported']);
    if (src.includes('flows.flow.')) {
      expand('flows.flow', [
        'created', 'updated', 'deleted', 'draft_saved', 'activated', 'deactivated',
        'triggers_updated', 'imported', 'exported', 'published', 'version_restored',
      ]);
    }
    if (src.includes('flows.table_row.')) expand('flows.table_row', ['created', 'updated', 'deleted']);
    if (src.includes('flows.function.')) expand('flows.function', ['created', 'updated', 'deleted', 'tested']);
    if (src.includes('flows.api_key.')) expand('flows.api_key', ['created', 'deleted']);
    if (src.includes('flows.settings.updated')) actions.add('flows.settings.updated');
    // omni-ai's are listed one by one.
    for (const m of src.matchAll(/\bai\.[a-z_]+\.[a-z_]+\b/g)) actions.add(m[0]);
  }

  return Array.from(actions).sort();
}

const CORE_AUDIT_FIXTURE = {
  audit_logs: [
    {
      id: 501,
      action: 'member.role_changed',
      actor_user_id: 10,
      actor_name: 'Nour Admin',
      actor_email: 'nour@demo.local',
      target_type: 'Omni::WorkspaceMembership',
      target_id: '20',
      metadata: { name: 'Salma', from: 'agent', to: 'supervisor' },
      ip_address: '10.0.0.5',
      user_agent: 'Mozilla/5.0',
      created_at: '2026-12-23T10:15:00Z',
    },
    {
      id: 502,
      action: 'flows.flow.published',
      actor_user_id: null,
      actor_name: null,
      actor_email: null,
      target_type: 'flows.flow',
      target_id: '9',
      metadata: { name: 'Welcome Flow' },
      ip_address: null,
      user_agent: null,
      created_at: '2026-12-23T09:00:00Z',
    },
  ],
  total: 2,
  page: 1,
  per_page: 20,
  timezone: 'Africa/Cairo',
  actions: ['member.role_changed', 'flows.flow.published'],
};

describe('Phase 11 B4 + F11–F14 — Audit Log UI & Server-Synced Action Translations', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage('en');
  });

  it('F12: every audit action the server can write (omni-core + flows.*) has both EN and AR translations', () => {
    const serverActions = collectServerAuditActions();
    expect(serverActions.length).toBeGreaterThan(70);

    const enActions = (enLocale as { auditLog?: { actions?: Record<string, string> } }).auditLog?.actions ?? {};
    const arActions = (arLocale as { auditLog?: { actions?: Record<string, string> } }).auditLog?.actions ?? {};

    const missingEn = serverActions.filter((a) => !enActions[a]);
    const missingAr = serverActions.filter((a) => !arActions[a]);

    expect(missingEn).toEqual([]);
    expect(missingAr).toEqual([]);
    expect(humanizeAuditAction('future.untranslated_event')).toBe('Future untranslated event');
  });

  it('G8: every AuditLog metadata key written by the server has EN and AR translations, and Arabic details have no English labels', async () => {
    const coreApp = path.resolve(process.cwd(), '../chatwoot/engines/omni_core/app');
    const serverKeys = new Set<string>();
    for (const file of walkRubyFiles(coreApp)) {
      const src = fs.readFileSync(file, 'utf8');
      if (!src.includes('AuditLog') && !src.includes('record_audit')) continue;
      for (const m of src.matchAll(/metadata\s*:\s*\{([^}]*)\}/g)) {
        const body = m[1];
        for (const k of body.matchAll(/([a-z][a-z0-9_]*)\s*:/g)) serverKeys.add(k[1]);
        for (const k of body.matchAll(/['"]([a-z][a-z0-9_]*)['"]\s*=>/g)) serverKeys.add(k[1]);
      }
    }
    expect(serverKeys.size).toBeGreaterThan(40);

    const enMeta = (enLocale as { auditLog?: { metadataKeys?: Record<string, string> } }).auditLog?.metadataKeys ?? {};
    const arMeta = (arLocale as { auditLog?: { metadataKeys?: Record<string, string> } }).auditLog?.metadataKeys ?? {};
    expect(Array.from(serverKeys).filter((k) => !enMeta[k])).toEqual([]);
    expect(Array.from(serverKeys).filter((k) => !arMeta[k])).toEqual([]);

    await i18n.changeLanguage('ar');
    const arEntries = formatMetadataEntries({ old_role: 'agent', active: true, subscribed: false }, i18n.t.bind(i18n));
    expect(arEntries).toEqual([
      { label: 'الدور السابق', value: 'وكيل' },
      { label: 'نشط', value: 'نعم' },
      { label: 'مشترك', value: 'لا' },
    ]);
  });

  it('F11 & F14: renders plain-word actions & targets, single title with InfoTip, label/value details (no raw JSON), and CSV export', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const user = userEvent.setup();
    const urls: string[] = [];

    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:mock'), writable: true });
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), writable: true });
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/audit-logs/export')) {
        return new Response('\uFEFFid,action\n501,member.role_changed\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="audit-logs.csv"',
          },
        });
      }
      return new Response(JSON.stringify(CORE_AUDIT_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const router = createMemoryRouter([{ path: '/organization/audit-log', element: <AuditLogView /> }], {
      initialEntries: ['/organization/audit-log'],
    });
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );

    // F14: title appears only ONCE
    expect(await screen.findAllByRole('heading', { name: 'Audit log' })).toHaveLength(1);
    expect(screen.getByTestId('audit-log-info')).toBeInTheDocument();

    // F11 & F12: plain-word actions & plain-word targets (never Omni::WorkspaceMembership #20)
    expect(screen.getByTestId('audit-action-501')).toHaveTextContent('Changed member role');
    expect(screen.getByTestId('audit-target-501')).toHaveTextContent('User: Salma');
    expect(screen.getByTestId('audit-target-501')).not.toHaveTextContent('Omni::WorkspaceMembership');
    expect(screen.getByTestId('audit-action-502')).toHaveTextContent('Published flow');
    expect(screen.getByTestId('audit-target-502')).toHaveTextContent('Flow: Welcome Flow');

    // F11: details drawer shows label/value list, NOT raw JSON <pre>
    await user.click(screen.getByTestId('audit-details-btn-501'));
    const drawer = await screen.findByTestId('audit-details-drawer');
    expect(drawer).toHaveTextContent('10.0.0.5');
    expect(screen.getByTestId('audit-metadata-list')).toHaveTextContent('Supervisor');
    expect(drawer.querySelector('pre')).toBeNull();

    // Apply filter & export CSV
    await user.type(screen.getByTestId('audit-filter-actor'), 'nour');
    await user.click(screen.getByTestId('audit-apply-btn'));
    await waitFor(() => expect(urls.some((u) => u.includes('actor=nour'))).toBe(true));

    await user.click(screen.getByTestId('audit-export-btn'));
    await waitFor(() => expect(urls.some((u) => u.includes('/audit-logs/export'))).toBe(true));
  });

  it('blocks non-admin roles from /organization/audit-log', async () => {
    useAuthStore.setState({ role: 'supervisor', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const router = createMemoryRouter(
      [
        {
          path: '/organization/audit-log',
          element: (
            <RequireRole min="admin">
              <AuditLogView />
            </RequireRole>
          ),
        },
        { path: '/access-denied', element: <div data-testid="denied">Denied</div> },
      ],
      { initialEntries: ['/organization/audit-log'] }
    );
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );
    expect(await screen.findByTestId('denied')).toBeInTheDocument();
  });
});
