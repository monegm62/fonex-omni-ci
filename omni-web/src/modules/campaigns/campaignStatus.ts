import type { Campaign, CampaignStatus } from '@/app/api';
import type { OmniBadgeProps } from '@/design-system/OmniBadge';

export const STATUS_TONES: Record<CampaignStatus, OmniBadgeProps['tone']> = {
  running: 'info', scheduled: 'teal', paused: 'warning', completed: 'success', cancelled: 'neutral', failed: 'danger',
};
export const OPEN_STATUSES: CampaignStatus[] = ['running', 'scheduled', 'paused'];
const PAUSE_REASONS = [
  'daily_limit', 'rate_limited', 'template_not_approved', 'quality', 'spam_limit', 'channel_disconnected', 'billing',
  'token_invalid', 'account_restricted', 'portfolio_pacing', 'utility_restricted', 'parameter_error',
  'policy_violation', 'account_review', 'workspace_suspended', 'marketing_api', 'many_refusals',
];
export const pauseReason = (c: Pick<Campaign, 'pause_reason'>) =>
  PAUSE_REASONS.includes(c.pause_reason ?? '') ? c.pause_reason : 'other';
/** Changes without anyone touching it: sending, waiting for its time, or resumed by the server. */
export const moving = (c: Campaign) =>
  c.status === 'running' || c.status === 'scheduled' || (c.status === 'paused' && c.pause_reason === 'daily_limit');

export const PAGE_SIZES = [20, 50, 100];
