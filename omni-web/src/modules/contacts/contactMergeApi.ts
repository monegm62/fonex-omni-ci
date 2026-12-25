import { useAuthStore } from '@/stores/auth.store';

export interface MergeContactSummary {
  id: number;
  name: string;
  email: string | null;
  phone_number: string | null;
}

export interface ContactDuplicatesResponse {
  enabled: boolean;
  duplicates: Array<{ contact: MergeContactSummary; reasons: Array<'phone' | 'email'> }>;
}

export interface MergeFieldRow {
  key: string;
  keep: unknown;
  other: unknown;
  result: unknown;
  outcome: 'kept' | 'filled' | 'also_kept' | 'lost';
}

export interface MergePreview {
  keep: MergeContactSummary;
  other: MergeContactSummary;
  fields: MergeFieldRow[];
  tags: string[];
  blocked: boolean;
  moving: { conversations: number; tickets: number; notes: number; orders: number };
}

const request = <T>(path: string, body?: unknown): Promise<T> =>
  useAuthStore.getState().api.request<T>(path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined);

export const contactMergeApi = {
  duplicates: (id: number) => request<ContactDuplicatesResponse>(`/contacts/${id}/duplicates`),
  reject: (id: number, otherId: number) => request<void>(`/contacts/${id}/duplicates/reject`, { other_id: otherId }),
  preview: (id: number, otherId: number, keepId: number) =>
    request<MergePreview>(`/contacts/${id}/merge-preview?other_id=${otherId}&keep_id=${keepId}`),
  merge: (id: number, otherId: number, keepId: number) =>
    request<{ contact_id: number }>(`/contacts/${id}/merge`, { other_id: otherId, keep_id: keepId }),
};
