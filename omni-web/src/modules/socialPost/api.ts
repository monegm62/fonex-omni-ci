import { useAuthStore } from '@/stores/auth.store';
import { fromDateField } from '@/lib/dates';

/** A post or an ad that people commented on, as Meta gave it: untrusted. */
export interface SocialPost {
  post_id: string;
  url: string | null;
  body: string | null;
  image_url: string | null;
  ad_id: string | null;
  ad_title: string | null;
  muted: boolean;
  muted_until: string | null;
  can_mute: boolean;
}

export interface MutedPost extends SocialPost {
  id: number;
  muted_at: string | null;
  skipped_comments: number;
}

const request = <T>(path: string, method = 'GET', body?: unknown) =>
  useAuthStore
    .getState()
    .api.request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const REFUSALS: Record<string, string> = {
  post_not_found: 'commentRules.postNotFound',
  muted_until_must_be_later: 'campaigns.send.past',
};

/** The words for a refusal of the server, which sends a code. */
export function refusalText(error: unknown, t: (key: string) => string): string {
  const message = error instanceof Error ? error.message : '';
  return REFUSALS[message] ? t(REFUSALS[message]) : message || t('common.error');
}

/** A day chosen here ends with it, on the clocks of the company. */
export const endOfDay = (date: string) => (date ? (fromDateField(`${date}T23:59:59`) ?? undefined) : undefined);

export const socialPostApi = {
  mute: (conversationId: number, date: string) =>
    request<{ post: MutedPost }>(`/inbox/conversations/${conversationId}/mute-post`, 'POST', { muted_until: endOfDay(date) }),
  unmute: (conversationId: number) =>
    request<{ post: MutedPost }>(`/inbox/conversations/${conversationId}/mute-post`, 'DELETE'),
  list: (channelId: number, page = 1) =>
    request<{ posts: MutedPost[]; more: boolean }>(`/channels/${channelId}/muted-posts?page=${page}`),
  add: (channelId: number, link: string, date: string) =>
    request<{ post: MutedPost }>(`/channels/${channelId}/muted-posts`, 'POST', { link, muted_until: endOfDay(date) }),
  remove: (channelId: number, id: number) =>
    request<{ post: MutedPost }>(`/channels/${channelId}/muted-posts/${id}`, 'DELETE'),
};
