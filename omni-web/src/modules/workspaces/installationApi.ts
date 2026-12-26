import type { OmniApiClient } from '@/app/api';

export type CompanyStatus = 'active' | 'suspended' | 'closed';

export interface CompanyLimits {
  max_users: number | null;
  max_channels: number | null;
  max_ai_cost_cents: number | null;
  ends_on: string | null;
}

export interface Company {
  id: number;
  name: string;
  status: CompanyStatus;
  member: boolean;
  users_count: number;
  admins_count: number;
  channels_count: number;
  conversations_30d: number;
  last_activity_at: string | null;
  ai_cost_cents: number | null;
  limits: CompanyLimits;
  admin_invitation: { name: string; email: string; status: string } | null;
}

export interface Maintenance {
  starts_at: string;
  ends_at: string;
  message: string | null;
}

export interface CompanyPage {
  workspaces: Company[];
  total: number;
  page: number;
  per_page: number;
  maintenance: Maintenance | null;
  support_url?: string | null;
}

export interface NewCompany {
  name: string;
  timezone: string;
  admin_name: string;
  admin_email: string;
}

export interface Licence {
  installation_id: string;
  state: 'none' | 'active' | 'ending' | 'grace' | 'ended';
  problem: string | null;
  clock_back: boolean;
  customer: string | null;
  plan_name: string | null;
  ends_on: string | null;
  grace_ends_on: string | null;
  limits: Record<'companies' | 'users' | 'channels', { used: number; limit: number | null }>;
}

interface Invited {
  email_sent?: boolean;
  link?: string;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const installationApi = (api: OmniApiClient) => ({
  list: (q: string, page: number) =>
    api.request<CompanyPage>(`/installation/workspaces?${new URLSearchParams({ q: q.trim(), page: String(page) })}`),
  create: (body: NewCompany) => api.request<{ workspace: Company } & Invited>('/installation/workspaces', json('POST', body)),
  update: (id: number, body: Partial<CompanyLimits> & { name?: string; status?: CompanyStatus }) =>
    api.request<{ workspace: Company }>(`/installation/workspaces/${id}`, json('PATCH', body)),
  inviteAdmin: (id: number, body: { name: string; email: string }) =>
    api.request<Invited>(`/installation/workspaces/${id}/admin-invitations`, json('POST', body)),
  setMaintenance: (body: Partial<Maintenance>) =>
    api.request<{ maintenance: Maintenance | null }>('/installation/maintenance', json('PUT', body)),
  setSupport: (support_url: string) =>
    api.request<{ support_url: string | null }>('/installation/support', json('PUT', { support_url })),
  licence: () => api.request<{ licence: Licence }>('/installation/licence'),
  uploadLicence: (licence: string) => api.request<{ licence: Licence }>('/installation/licence', json('PUT', { licence })),
});
