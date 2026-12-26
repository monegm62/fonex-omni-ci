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
  /** Another company uses the same Meta app secret. */
  shared_meta_app?: boolean;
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

export interface MessageCleanup {
  on: boolean;
  /** Every company was counted once. */
  counted: boolean;
  messages: number;
  counted_at: string | null;
  deleted: number;
  workspaces: Array<{
    id: number;
    name: string;
    months: number;
    messages: number;
    /** A shorter time that starts later: its messages are not in the number yet. */
    pending_months: number | null;
    pending_at: string | null;
    failing: boolean;
    last_good_night: string | null;
    left_files: number;
  }>;
}

export type BackupPlace = 'folder' | 'ssh' | 's3';

/** What the scripts on the server said: a code this app translates, and the words of the other side. */
export interface ServerProblem {
  ok: boolean;
  code: string;
  text?: string;
}
type TestResult = ServerProblem & { id: number };
/** refused: addresses that the mail server did not take. */
type MailResult = ServerProblem & { refused?: string[]; at?: number };
/** copy: the backup was made, only sending the copy failed. */
type JobState = ServerProblem & { at: number; copy?: boolean };

export interface Backup {
  place: BackupPlace | null;
  settings: Record<string, string>;
  secret_set: boolean;
  place_test: number;
  host_key_confirmed: boolean;
  emails: string[];
  alert_test: number;
  password_chosen_at: string | null;
  mail_server: boolean;
  server_silent: boolean;
  /** Empty until the server has looked for the first time. Times are seconds. */
  server: {
    newest?: { at: number; bytes: number; password: boolean } | null;
    backup?: JobState | null;
    verify?: JobState | null;
    proved_at?: number | null;
    place_test?: TestResult | null;
    alert_test?: (MailResult & { id: number }) | null;
    /** The last real alert. */
    alert_mail?: MailResult | null;
    /** Secrets that the server cannot open, and whether it still uses the earlier choices. */
    unreadable?: string[];
    stale?: boolean;
    fingerprint?: { host: string; print: string } | null;
    disks?: Array<{ folder: string; free: number }>;
    public_key?: string;
    place_on_server?: boolean;
    emails_on_server?: boolean;
    webhook_on_server?: boolean;
  };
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
  messageCleanup: () => api.request<{ message_cleanup: MessageCleanup }>('/installation/message-cleanup'),
  /** `seen`: the number that was on the screen; another one is refused. */
  setMessageCleanup: (on: boolean, seen: number) =>
    api.request<{ message_cleanup: MessageCleanup }>('/installation/message-cleanup', json('PUT', { on, seen })),
  backup: () => api.request<{ backup: Backup }>('/installation/backup'),
  setBackupPlace: (body: Record<string, string | undefined>) => api.request<{ backup: Backup }>('/installation/backup/place', json('PUT', body)),
  testBackupPlace: () => api.request<{ backup: Backup }>('/installation/backup/place/test', json('POST', {})),
  confirmBackupHost: (fingerprint: string) => api.request<{ backup: Backup }>('/installation/backup/place/host', json('PUT', { fingerprint })),
  setBackupEmails: (emails: string[]) => api.request<{ backup: Backup }>('/installation/backup/emails', json('PUT', { emails })),
  testBackupAlert: () => api.request<{ backup: Backup }>('/installation/backup/emails/test', json('POST', {})),
  setBackupPassword: (password: string, password_confirmation: string) =>
    api.request<{ backup: Backup }>('/installation/backup/password', json('PUT', { password, password_confirmation })),
});
