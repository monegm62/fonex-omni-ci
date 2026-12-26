import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UserManager } from 'oidc-client-ts';
import { AuthProvider } from '@/app/AuthProvider';
import { setOidcManagerForTest } from '@/app/oidc';
import { useAuthStore } from '@/stores/auth.store';

let renewFailed: (err: Error) => void;
const signinSilent = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  signinSilent.mockReset();
  setOidcManagerForTest({
    getUser: vi.fn().mockResolvedValue({ access_token: 'tok-1', expires_in: 20 }),
    signinSilent,
    events: {
      addUserLoaded: vi.fn(),
      removeUserLoaded: vi.fn(),
      addSilentRenewError: (cb: (err: Error) => void) => {
        renewFailed = cb;
      },
      removeSilentRenewError: vi.fn(),
    },
  } as unknown as UserManager);
  useAuthStore.setState({ initialized: true, accessToken: 'tok-1' });
});

afterEach(() => {
  setOidcManagerForTest(null);
  useAuthStore.getState().reset();
  vi.useRealTimers();
});

it('tries a silent renewal again when the network was not up yet', async () => {
  signinSilent
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValue({ access_token: 'tok-2', expires_in: 900 });
  render(<AuthProvider>app</AuthProvider>);
  await act(async () => {
    renewFailed(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(signinSilent).toHaveBeenCalledTimes(3);
  expect(useAuthStore.getState().accessToken).toBe('tok-2');
});

it('does not try again when Keycloak refused', async () => {
  render(<AuthProvider>app</AuthProvider>);
  await act(async () => {
    renewFailed(Object.assign(new Error('invalid_grant'), { name: 'ErrorResponse' }));
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(signinSilent).not.toHaveBeenCalled();
});
