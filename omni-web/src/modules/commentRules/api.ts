import { useAuthStore } from '@/stores/auth.store';

export interface RulePost {
  post_id: string;
  permalink?: string | null;
  text?: string | null;
}

export interface RuleButton {
  title: string;
  url: string;
}

export interface CommentRule {
  id: number;
  name: string;
  enabled: boolean;
  channel_config_ids: number[];
  post_scope: 'all' | 'specific';
  posts: RulePost[];
  keywords: string[];
  private_message: string;
  buttons: RuleButton[];
  public_replies: string[];
  paused_reason: string | null;
  paused_code: string | null;
  /** Pages Meta refused while the rule goes on for its others. */
  paused_channels?: Array<{ channel_id: number; reason: string; code: string | null }>;
}

export interface RuleChannel {
  id: number;
  name: string;
  kind: 'facebook_comments' | 'instagram_comments';
}

export interface RuleRun {
  id: number;
  rule_name: string | null;
  status: string;
  reason: string | null;
  meta_code: string | null;
  commenter_name: string;
  comment: string;
  permalink_url: string | null;
  created_at: string;
}

export type CommentRuleInput = Omit<CommentRule, 'id' | 'paused_reason' | 'paused_code' | 'paused_channels'>;

const request = <T>(path: string, method = 'GET', body?: unknown) =>
  useAuthStore
    .getState()
    .api.request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const commentRulesApi = {
  list: () => request<{ enabled: boolean; rules: CommentRule[]; channels: RuleChannel[] }>('/comment-rules'),
  runs: () => request<{ runs: RuleRun[] }>('/comment-rules/runs'),
  create: (input: CommentRuleInput) => request<{ rule: CommentRule }>('/comment-rules', 'POST', input),
  update: (id: number, input: Partial<CommentRuleInput>) =>
    request<{ rule: CommentRule }>(`/comment-rules/${id}`, 'PATCH', input),
  remove: (id: number) => request<{ deleted: boolean }>(`/comment-rules/${id}`, 'DELETE'),
  posts: (channelId: number) => request<{ posts: RulePost[] }>(`/comment-rules/posts?channel_id=${channelId}`),
  findPost: (channelId: number, link: string) =>
    request<{ post: RulePost }>('/comment-rules/posts', 'POST', { channel_id: channelId, link }),
};
