import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { ApiError } from '@/app/api';
import { i18n } from '@/app/i18n';
import { invitationErrorText } from '@/app/invitationErrors';
import { licenceErrorKey } from '@/app/licenceErrors';
import { InstallationBanners } from '@/components/shell/InstallationBanners';
import { errorKey } from '@/modules/campaigns/campaignFormat';
import type { Licence } from '@/modules/workspaces/installationApi';
import { LicenceCard } from '@/modules/workspaces/LicenceCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const none: Licence = {
  installation_id: '0f0e0d0c-0b0a-4908-8706-050403020100',
  state: 'none',
  problem: null,
  clock_back: false,
  customer: null,
  plan_name: null,
  ends_on: null,
  grace_ends_on: null,
  limits: { companies: { used: 1, limit: null }, users: { used: 4, limit: null }, channels: { used: 2, limit: null } },
};
const active: Licence = {
  ...none,
  state: 'active',
  customer: 'Demo Customer',
  plan_name: 'Standard',
  ends_on: '2027-12-31',
  grace_ends_on: '2028-01-14',
  limits: { companies: { used: 1, limit: 3 }, users: { used: 4, limit: 25 }, channels: { used: 2, limit: null } },
};

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const show = (element: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  void i18n.changeLanguage('en');
  useAuthStore.setState({ hydrateFromApi: vi.fn(async () => true) as never, licence: null, subscription: null, maintenance: null });
});

describe("the owner's licence card", () => {
  it('shows the installation without a licence, says why a file is refused, and then what the good one allows', async () => {
    const sent: unknown[] = [];
    const replies = [answer({ error: 'other_installation' }, 422), answer({ error: 'strange' }, 500), answer({ licence: active })];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toContain('/installation/licence');
      if (init?.method !== 'PUT') return answer({ licence: none });
      sent.push(JSON.parse(String(init.body)));
      return replies[sent.length - 1];
    });
    const toast = vi.spyOn(useUiStore.getState(), 'pushToast');
    const user = userEvent.setup();
    show(<LicenceCard />);

    const card = await screen.findByTestId('licence-card');
    expect(await within(card).findByText('No license')).toBeInTheDocument();
    expect(card).toHaveTextContent(none.installation_id);
    expect(card).not.toHaveTextContent('Grace period ends on');

    const file = new File(['FXL1.demo.payload.signature'], 'demo.lic');
    await user.upload(screen.getByTestId('licence-file'), file);
    expect(await screen.findByRole('alert')).toHaveTextContent('This license is for another installation.');
    await user.upload(screen.getByTestId('licence-file'), file);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('common.error')));
    await user.upload(screen.getByTestId('licence-file'), file);

    expect(await within(card).findByText('Demo Customer')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    for (const text of ['Active', 'Standard', '2027-12-31', '2028-01-14', '1 / 3', '4 / 25']) expect(card).toHaveTextContent(text);
    expect(sent[2]).toEqual({ licence: 'FXL1.demo.payload.signature' });
    expect(toast).toHaveBeenCalledWith({ type: 'success', title: 'Uploaded successfully!' });
    expect(useAuthStore.getState().hydrateFromApi).toHaveBeenCalled();
  });

  it('names a licence that cannot be read and a clock that was set back', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(answer({ licence: { ...none, state: 'grace', problem: 'invalid', clock_back: true } }));
    show(<LicenceCard />);
    const problem = await screen.findByTestId('licence-problem');
    expect(problem).toHaveTextContent('The license file is not valid.');
    expect(problem).toHaveTextContent('The clock of this server was set back.');
  });

  it('says when it cannot be read, and still takes a new one', async () => {
    const replies = [answer({ error: 'older' }, 422), answer({ licence: active })];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method !== 'PUT') throw new Error('offline');
      return replies.shift()!;
    });
    const user = userEvent.setup();
    show(<LicenceCard />);
    expect(await screen.findByText(i18n.t('common.error'))).toBeInTheDocument();
    const file = new File(['FXL1.demo.payload.signature'], 'demo.lic');
    await user.upload(screen.getByTestId('licence-file'), file);
    expect(await screen.findByRole('alert')).toHaveTextContent('This license is older than the current one.');
    await user.upload(screen.getByTestId('licence-file'), file);
    expect(await screen.findByText('Demo Customer')).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('common.error'))).not.toBeInTheDocument();
  });
});

describe('the banner', () => {
  it.each([
    [{ state: 'ending', ends_on: '2027-12-31', grace_ends_on: '2028-01-14' }, 'ends on 2027-12-31'],
    [{ state: 'grace', ends_on: '2027-12-31', grace_ends_on: '2028-01-14' }, 'After 2028-01-14 nothing new can be added'],
    [{ state: 'ended' }, 'Nothing new can be added'],
  ] as const)('%j says %s, and can be put off once', async (licence, text) => {
    useAuthStore.setState({ licence });
    const user = userEvent.setup();
    show(<InstallationBanners />);
    expect(screen.getByTestId('licence-banner')).toHaveTextContent(text);
    await user.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('licence-banner')).not.toBeInTheDocument();
  });

  it('is not there without a notice', () => {
    show(<InstallationBanners />);
    expect(screen.queryByTestId('licence-banner')).not.toBeInTheDocument();
  });
});

describe('a refused addition', () => {
  it('is said in the words of the reader, on every screen that adds', () => {
    const ended = new ApiError(422, 'English', { error: 'unprocessable_entity', code: 'licence_ended' });
    expect(errorKey(ended)).toBe('licence.refused');
    expect(licenceErrorKey(new ApiError(422, 'x', { code: 'channels_limit_reached' }))).toBe('licence.maxChannels');
    expect(licenceErrorKey(new Error('offline'))).toBeNull();
    const seats = new ApiError(422, 'English', { error: 'licence_seats_full' });
    expect(invitationErrorText(seats, i18n.t.bind(i18n) as never)).toBe('The license of this installation has no seats left.');
    const full = new ApiError(422, 'English', { error: 'companies_limit_reached' });
    expect(invitationErrorText(full, i18n.t.bind(i18n) as never)).toBe('You’ve reached your maximum number of Workspaces');
  });
});
