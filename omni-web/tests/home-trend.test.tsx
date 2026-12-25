import { afterEach, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { HomeView } from '@/modules/home/HomeView';
import { useAuthStore } from '@/stores/auth.store';
import { renderWithProviders } from './renderWithProviders';

afterEach(() => vi.restoreAllMocks());

it('points the arrow down for a falling figure and up for a rising one', async () => {
  const { api } = useAuthStore.getState();
  vi.spyOn(api, 'getHomeReportsSummary').mockResolvedValue({
    timezone: 'UTC',
    last_24h: { count: 0, delta_pct: -100 },
    this_week: { count: 11, delta_pct: 100 },
  } as Awaited<ReturnType<typeof api.getHomeReportsSummary>>);

  renderWithProviders(<HomeView />);

  await waitFor(() => expect(screen.getByTestId('home-live-delta')).toHaveTextContent('-100%'));
  const icon = (id: string) => screen.getByTestId(id).previousElementSibling;
  expect(icon('home-live-delta')).toHaveClass('lucide-trending-down');
  expect(screen.getByTestId('home-week-delta')).toHaveTextContent('+100%');
  expect(icon('home-week-delta')).toHaveClass('lucide-trending-up');
});
