import type { OmniApiClient } from '@/app/api';

export type MailScope = 'company' | 'installation';
export type MailSecurity = 'tls' | 'starttls' | 'none';

export interface MailServer {
  enabled: boolean;
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  /** The password itself is never sent back. */
  password_set: boolean;
  sender_name: string;
  sender_email: string;
  failing: { reason: string; at?: string; alert_id?: number } | null;
}

export type MailServerInput = Omit<MailServer, 'password_set' | 'failing'> & { password?: string };

export const mailServerApi = (api: OmniApiClient, scope: MailScope) => {
  const path = scope === 'installation' ? '/installation/mail-server' : '/mail-server';
  return {
    get: () => api.request<{ mail_server: MailServer }>(path),
    save: (body: MailServerInput) => api.request<{ mail_server: MailServer }>(path, { method: 'PUT', body: JSON.stringify(body) }),
    test: () => api.request<{ ok: boolean; reason?: string }>(`${path}/test`, { method: 'POST' }),
  };
};
