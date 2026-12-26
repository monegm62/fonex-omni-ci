import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { i18n } from '@/app/i18n';
import type { AdReferral } from '@/app/api';
import { AdReferralCard } from '@/modules/adSource/AdReferralCard';
import { CommentRuleForm } from '@/modules/commentRules/CommentRuleForm';
import { CommentRulesView } from '@/modules/commentRules/CommentRulesView';
import { AdsReportView } from '@/modules/reports/AdsReportView';
import { useAuthStore } from '@/stores/auth.store';

const referral: AdReferral = {
  message_id: 1,
  platform: 'whatsapp',
  source_type: 'ad',
  ad_id: '1200001',
  title: 'Summer offer',
  body: 'Half price',
  url: 'https://ad.example.test/1',
  image_url: 'https://img.example.test/a.jpg',
  video_url: null,
  received_at: '2026-01-15T10:00:00Z',
  ref: null,
};

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.restoreAllMocks();
});

describe('Ad source card', () => {
  it('shows the ad with a picture that sends no referrer and a link in a new tab', () => {
    const { container } = renderWithProviders(<AdReferralCard referral={referral} />);

    expect(screen.getByText('Started from an ad')).toBeInTheDocument();
    expect(screen.getByText('Click-to-WhatsApp ad')).toBeInTheDocument();
    expect(container.querySelector('img')).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(screen.getByRole('link', { name: 'View ad' })).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('draws no picture and no link for an unsafe address', () => {
    const { container } = renderWithProviders(
      <AdReferralCard referral={{ ...referral, url: 'javascript:alert(1)', image_url: 'http://img.example.test/a.jpg' }} />
    );

    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('Auto private replies', () => {
  function mockApi() {
    const calls: Array<{ path: string; method: string; body: unknown }> = [];
    vi.spyOn(useAuthStore.getState().api, 'request').mockImplementation(async (path: string, init: RequestInit = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (path === '/comment-rules/runs') {
        return {
          runs: [
            { id: 1, rule_name: 'Price', status: 'skipped', reason: 'too_old', meta_code: null, commenter_name: 'Hana',
              comment: 'price?', permalink_url: null, created_at: '2026-10-01T10:00:00Z' },
          ],
        };
      }
      if (path === '/comment-rules' && !init.method?.startsWith('P')) {
        return {
          enabled: false,
          channels: [{ id: 5, name: 'Page comments', kind: 'facebook_comments' }],
          rules: [
            { id: 10, name: 'Two pages', enabled: true, channel_config_ids: [5, 6], post_scope: 'all', posts: [], keywords: [],
              private_message: 'Hi', buttons: [], public_replies: [], paused_reason: null, paused_code: null,
              paused_channels: [{ channel_id: 5, reason: 'Blocked by Meta', code: '368' }] },
            { id: 9, name: 'Price', enabled: true, channel_config_ids: [5], post_scope: 'all', posts: [], keywords: [],
              private_message: 'Hi', buttons: [], public_replies: [], paused_reason: 'Meta says no', paused_code: '368' },
          ],
        };
      }
      return { rule: {} };
    });
    const patch = vi
      .spyOn(useAuthStore.getState().api, 'updateLivechatSettings')
      .mockResolvedValue({} as never);
    return { calls, patch };
  }

  it('keeps a half-typed rule when the list cannot be read again', async () => {
    const user = userEvent.setup();
    mockApi();
    renderWithProviders(<CommentRulesView />);
    const add = await screen.findByTestId('btn-add-rule');
    const toggle = await screen.findByTestId('toggle-comment-rules');
    await user.click(add);
    const field = document.querySelector<HTMLInputElement>('form input')!;
    await user.type(field, 'Half typed');
    const typed = field.value;
    vi.spyOn(useAuthStore.getState().api, 'updateLivechatSettings').mockResolvedValue({} as never);
    vi.spyOn(useAuthStore.getState().api, 'request').mockRejectedValue(new Error('down'));
    await user.click(toggle);
    expect(await screen.findByTestId('load-failed')).toBeInTheDocument();
    expect(typed).toContain('Half typed');
    expect(document.querySelector<HTMLInputElement>('form input')?.value).toBe(typed);
  });

  it('shows why a rule is paused and why a comment was skipped, and turns sending on', async () => {
    const { patch } = mockApi();
    renderWithProviders(<CommentRulesView />);

    expect(await screen.findByTestId('rule-paused-9')).toHaveTextContent('Meta says no');
    // Only one of its pages: the rule stays On and names the page.
    const both = screen.getByTestId('comment-rule-10');
    expect(within(both).getByRole('alert')).toHaveTextContent('Page comments: Paused: Blocked by Meta (368)');
    expect(within(both).getByRole('switch')).toBeChecked();
    expect(within(screen.getByTestId('comment-rule-runs')).getByText(/too old to reply/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('toggle-comment-rules'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ comment_rules_enabled: true }));
  });

  it('saves a new rule with one keyword per line', async () => {
    const { calls } = mockApi();
    renderWithProviders(<CommentRulesView />);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('btn-add-rule'));
    const form = screen.getByTestId('comment-rule-form');
    await user.type(within(form).getByLabelText('Name'), 'Offers');
    await user.click(within(form).getByLabelText('Page comments'));
    await user.type(within(form).getByLabelText('Keywords'), 'price{Enter}سعر');
    await user.type(within(form).getByLabelText('Private message'), 'Hello');
    await user.click(within(form).getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeDefined());
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      name: 'Offers',
      channel_config_ids: [5],
      post_scope: 'all',
      keywords: ['price', 'سعر'],
      private_message: 'Hello',
    });
  });
});

describe('The public reply of a rule', () => {
  const rule = { id: 9, name: 'Price', enabled: true, channel_config_ids: [5], post_scope: 'all', posts: [], keywords: [],
    private_message: 'Hi', buttons: [], public_replies: ['Check your messages'], paused_reason: null, paused_code: null };

  it('needs five different texts once somebody writes it, and leaves an older rule alone', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(
      <CommentRuleForm
        rule={rule as never}
        channels={[{ id: 5, name: 'Page comments', kind: 'facebook_comments' } as never]}
        onSave={onSave}
        onCancel={vi.fn()}
      />
    );
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeEnabled();

    await user.type(screen.getByLabelText('Public reply'), '{Enter}check your  messages{Enter}b{Enter}c{Enter}d');
    expect(screen.getByText('Write at least 5 different replies')).toBeInTheDocument();
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText('Public reply'), '{Enter}e');
    expect(screen.queryByText('Write at least 5 different replies')).not.toBeInTheDocument();
    await user.click(save);
    expect(onSave.mock.lastCall?.[0].public_replies).toHaveLength(6);
  });
});

describe('Conversations from ads report', () => {
  it('lists each ad with its sales per currency, and no link for an unsafe address', async () => {
    vi.spyOn(useAuthStore.getState().api, 'request').mockResolvedValue({
      rows: [
        { key: '1200001', ad_id: '1200001', title: 'Summer offer', url: 'javascript:alert(1)', conversations: 3, resolved: 1,
          orders: 2, sales: [{ currency: 'EGP', amount_cents: 5000 }] },
      ],
      pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
    });
    renderWithProviders(<AdsReportView />);

    expect(await screen.findByText('Summer offer')).toBeInTheDocument();
    expect(screen.getByText(/EGP\s*50\.00/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Summer offer' })).toBeNull();
  });
});
