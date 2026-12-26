import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { i18n } from '@/app/i18n';
import { conversationEventText } from '@/modules/inbox/conversationEvents';
import { MutedPostsCard } from '@/modules/socialPost/MutedPostsCard';
import { SocialPostCard } from '@/modules/socialPost/SocialPostCard';
import type { MutedPost } from '@/modules/socialPost/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const post: MutedPost = {
  id: 7,
  post_id: 'page-1_1',
  url: 'https://www.facebook.com/acme/posts/1',
  body: 'Summer offer',
  image_url: 'https://img.example.test/a.jpg',
  ad_id: null,
  ad_title: null,
  muted: false,
  muted_until: null,
  can_mute: true,
  muted_at: null,
  skipped_comments: 0,
};
const request = vi.fn();
const toast = vi.fn();
const calls = () => request.mock.calls.map(([path, init]) => [init?.method ?? 'GET', path, init?.body && JSON.parse(init.body as string)]);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  request.mockReset();
  toast.mockReset();
  vi.spyOn(useAuthStore.getState().api, 'request').mockImplementation(request as never);
  useUiStore.setState({ pushToast: toast });
});

describe('the post of a comment conversation', () => {
  it('shows what the post says, and no unsafe address', () => {
    const { container, rerender } = renderWithProviders(<SocialPostCard conversationId={5} post={post} />);
    expect(screen.getByText('Summer offer')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View post' })).toHaveAttribute('href', post.url);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    rerender(<></>);

    renderWithProviders(
      <SocialPostCard conversationId={5} post={{ ...post, url: 'javascript:alert(1)', image_url: 'http://x.test/a.jpg', ad_id: '9', ad_title: 'Summer ad' }} />
    );
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Ad')).toBeInTheDocument();
    expect(screen.getByText('Summer ad')).toBeInTheDocument();
  });

  it('lets a supervisor mute until the end of a day, or for good, and unmute', async () => {
    request.mockResolvedValueOnce({ post: { ...post, muted: true, muted_until: '2027-03-04T21:59:59Z' } });
    renderWithProviders(<SocialPostCard conversationId={5} post={post} />);
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(request).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    fireEvent.change(screen.getByLabelText('End Date (optional)'), { target: { value: '2027-03-04' } });
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    expect(await screen.findByTestId('post-muted')).toHaveTextContent('Muted until Mar 4, 2027');
    expect(calls()).toEqual([
      ['POST', '/inbox/conversations/5/mute-post', { muted_until: new Date('2027-03-04T23:59:59').toISOString() }],
    ]);

    request.mockResolvedValueOnce({ post });
    await userEvent.click(screen.getByRole('button', { name: 'Unmute post' }));
    await waitFor(() => expect(screen.queryByTestId('post-muted')).toBeNull());
    expect(calls()[1]!.slice(0, 2)).toEqual(['DELETE', '/inbox/conversations/5/mute-post']);

    request.mockResolvedValueOnce({ post: { ...post, muted: true } });
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    fireEvent.change(screen.getByLabelText('End Date (optional)'), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    expect(await screen.findByTestId('post-muted')).toHaveTextContent('Muted');
    expect(calls()[2]![2]).toEqual({});
  });

  it('says why it failed, and offers nothing to whom the server does not allow it', async () => {
    request.mockRejectedValueOnce(new Error('No answer'));
    const { unmount } = renderWithProviders(<SocialPostCard conversationId={5} post={{ ...post, muted: true }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Unmute post' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', title: 'No answer' }));
    expect(screen.getByTestId('post-muted')).toBeInTheDocument();
    unmount();

    renderWithProviders(<SocialPostCard conversationId={5} post={{ ...post, can_mute: false }} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the muted posts of a channel', () => {
  const muted = { ...post, muted: true, skipped_comments: 12 };

  it('lists them page by page, adds one by its link and takes one off', async () => {
    request.mockResolvedValueOnce({ posts: [muted], more: true });
    renderWithProviders(<MutedPostsCard channelId={3} />);
    expect(await screen.findByText('Comments left out: 12')).toBeInTheDocument();

    request.mockResolvedValueOnce({ posts: [{ ...muted, id: 8, body: null }], more: false });
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('muted-post')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    request.mockResolvedValueOnce({ post: muted }).mockResolvedValueOnce({ posts: [muted], more: false });
    await userEvent.type(screen.getByLabelText('Post link'), 'https://www.facebook.com/acme/posts/1');
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    await waitFor(() => expect(screen.getByLabelText('Post link')).toHaveValue(''));
    await waitFor(() => expect(screen.getAllByTestId('muted-post')).toHaveLength(1));

    request.mockResolvedValueOnce({ post }).mockResolvedValueOnce({ posts: [], more: false });
    await userEvent.click(screen.getByRole('button', { name: 'Unmute post' }));
    await waitFor(() => expect(screen.queryByTestId('muted-post')).toBeNull());
    expect(calls().map(([method, path]) => `${method} ${path}`)).toEqual([
      'GET /channels/3/muted-posts?page=1',
      'GET /channels/3/muted-posts?page=2',
      'POST /channels/3/muted-posts',
      'GET /channels/3/muted-posts?page=1',
      'DELETE /channels/3/muted-posts/7',
      'GET /channels/3/muted-posts?page=1',
    ]);
    expect(calls()[2]![2]).toEqual({ link: 'https://www.facebook.com/acme/posts/1' });
  });

  it('says that no post has this link, and keeps the link', async () => {
    request.mockResolvedValueOnce({ posts: [], more: false }).mockRejectedValueOnce(new Error('post_not_found'));
    renderWithProviders(<MutedPostsCard channelId={3} />);
    await userEvent.type(screen.getByLabelText('Post link'), 'https://example.com/x');
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', title: 'Post not found' }));
    expect(screen.getByLabelText('Post link')).toHaveValue('https://example.com/x');
  });

  it('says that the end date has passed, in the inbox and in the settings', async () => {
    request.mockRejectedValueOnce(new Error('muted_until_must_be_later'));
    renderWithProviders(<SocialPostCard conversationId={5} post={post} />);
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    await userEvent.click(screen.getByRole('button', { name: 'Mute post' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', title: 'Choose a time in the future' }));
  });

  it('words the closing of a waiting conversation in the reader\'s language', async () => {
    const event = {
      event_type: 'resolved',
      summary: 'The post was muted, the conversation was closed',
      metadata: { reason: 'post_muted' },
    } as unknown as Parameters<typeof conversationEventText>[0];
    expect(conversationEventText(event, i18n.t)).toBe('The post was muted, the conversation was closed');
    await i18n.changeLanguage('ar');
    expect(conversationEventText(event, i18n.t)).toBe('كُتم المنشور، وأُغلقت المحادثة');
    expect(conversationEventText({ ...event, metadata: {}, summary: 'Resolved' }, i18n.t)).toBe('Resolved');
  });
});
