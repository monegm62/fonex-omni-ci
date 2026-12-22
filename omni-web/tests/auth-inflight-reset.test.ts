import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserManager } from 'oidc-client-ts';
import { setOidcManagerForTest } from '@/app/oidc';
import { useAuthStore } from '@/stores/auth.store';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// reset() starts a fresh in-flight slot; a request from before the reset that settles later
// must not clear the slot of the request that replaced it.
describe('auth store in-flight requests after reset()', () => {
  beforeEach(() => {
    useAuthStore.getState().reset();
  });

  afterEach(() => {
    setOidcManagerForTest(null);
    vi.restoreAllMocks();
  });

  it('an old login request settling does not drop the current one', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const signinRedirect = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);

    const oldLogin = useAuthStore.getState().loginWithKeycloak();
    useAuthStore.getState().reset();
    const currentLogin = useAuthStore.getState().loginWithKeycloak();
    first.resolve();
    await oldLogin;

    expect(useAuthStore.getState().loginWithKeycloak()).toBe(currentLogin);
    expect(signinRedirect).toHaveBeenCalledTimes(2);
  });

  it('an old callback exchange settling does not drop the current one', async () => {
    const first = deferred<never>();
    const second = deferred<never>();
    const signinRedirectCallback = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValue(new Promise(() => undefined));
    setOidcManagerForTest({ signinRedirectCallback } as unknown as UserManager);

    const oldCallback = useAuthStore.getState().completeOidcCallback();
    useAuthStore.getState().reset();
    const currentCallback = useAuthStore.getState().completeOidcCallback();
    first.reject(new Error('code already used'));
    await expect(oldCallback).rejects.toThrow('code already used');

    expect(useAuthStore.getState().completeOidcCallback()).toBe(currentCallback);
    expect(signinRedirectCallback).toHaveBeenCalledTimes(2);
  });
});
