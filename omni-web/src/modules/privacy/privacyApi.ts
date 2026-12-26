import { useAuthStore } from '@/stores/auth.store';

export type PrivacyKind = 'export' | 'erase';
export type SubjectType = 'contact' | 'user';

export interface PrivacyRequest {
  id: number;
  kind: PrivacyKind;
  status: 'pending' | 'running' | 'waiting' | 'failed' | 'completed';
  keep_text: boolean;
  /** What did not finish, and why: { "omni-ai": "unreachable" } */
  services: Record<string, string>;
  subject: { type: SubjectType; id: number; name: string };
  requested_by: string | null;
  created_at: string;
  completed_at: string | null;
  expires_at: string | null;
  expired: boolean;
  can_download: boolean;
}

export interface FoundSubject {
  type: SubjectType;
  id: number;
  name: string;
  email: string | null;
  phone_number: string | null;
}

export interface PrivacySubject extends FoundSubject {
  erased: boolean;
  held: boolean;
  open_request: PrivacyKind | null;
  same_address: Array<{ id: number; name: string }>;
}

export interface PrivacyHold {
  contact_id: number;
  name: string;
  placed_by: string | null;
  created_at: string;
}

export interface NewRequest {
  subject_type: SubjectType;
  subject_id: number;
  kind: PrivacyKind;
  keep_text?: boolean;
  confirm_name?: string;
}

export interface MessageRetention {
  /** 0: no limit */
  months: number;
  pending_months: number | null;
  pending_at: string | null;
  choices: number[];
  /** Turned on for the whole installation. */
  on: boolean;
}

/** `workspaceId`: a suspended or closed company, which cannot be opened. Without it, the open one. */
export function privacyApi(workspaceId?: number) {
  const api = () => useAuthStore.getState().api;
  const headers = workspaceId ? { 'X-Omni-Workspace-Id': String(workspaceId) } : undefined;
  const send = <T>(path: string, method = 'GET', body?: unknown) =>
    api().request<T>(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return {
    list: (page: number) => send<{ requests: PrivacyRequest[]; has_more: boolean }>(`/privacy-requests?page=${page}`),
    holds: () => send<{ holds: PrivacyHold[]; has_more: boolean }>('/privacy-requests/holds'),
    subject: (type: SubjectType, id: number) =>
      send<{ subject: PrivacySubject }>(`/privacy-requests/subject?subject_type=${type}&subject_id=${id}`),
    search: (type: SubjectType, q: string) =>
      send<{ subjects: FoundSubject[] }>(`/privacy-requests/subjects?type=${type}&q=${encodeURIComponent(q)}`),
    create: (request: NewRequest) => send<{ request: PrivacyRequest }>('/privacy-requests', 'POST', request),
    retry: (id: number) => send<{ request: PrivacyRequest }>(`/privacy-requests/${id}/retry`, 'POST'),
    hold: (contactId: number, on: boolean) =>
      send<{ subject: PrivacySubject }>(`/privacy-holds/${contactId}`, on ? 'PUT' : 'DELETE'),
    retention: () => send<{ message_retention: MessageRetention }>('/message-retention'),
    /** null: too many to count while somebody waits. */
    olderMessages: (months: number) => send<{ messages: number | null }>(`/message-retention/preview?months=${months}`),
    setRetention: (months: number) => send<{ message_retention: MessageRetention }>('/message-retention', 'PUT', { months }),
    takeBackRetention: () => send<{ message_retention: MessageRetention }>('/message-retention/pending', 'DELETE'),
    download: (id: number) => api().fetchBlob(`/privacy-requests/${id}/download`, { headers }),
  };
}
