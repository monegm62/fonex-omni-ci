import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 12 invitations: Users, Invitations, the invite dialog, My Invitations and the page behind
 * an invitation link, in English and Arabic, at 1536 px and 375 px. The API is mocked.
 */
const SHOTS = process.env.INVITATIONS_SHOTS;
const TOKEN = 'e2e-raw-invitation-token';
const LINK = `https://omni.demo.test/app/invitation#${TOKEN}`;

type Locale = 'en' | 'ar';

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

function invitation(id: number, name: string, status: string, role = 'agent') {
  return {
    id,
    name,
    email: `guest${id}@demo.local`,
    role,
    status,
    initials: 'GD',
    expires_at: '2026-12-26T10:00:00Z',
    created_at: '2026-12-25T10:00:00Z',
  };
}

async function mockApi(
  page: Page,
  { locale, role, account = false }: { locale: Locale; role: 'admin' | null; account?: boolean }
) {
  const ar = locale === 'ar';
  const workspace = { id: 1, name: ar ? 'شركة النيل' : 'Nile Demo' };
  await page.route('**/api/omni/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/omni\/v1/, '');
    const key = `${request.method()} ${path}`;
    const answers: Record<string, unknown> = {
      'GET /me': {
        user: {
          id: 10,
          chatwoot_user_id: 10,
          name: ar ? 'نور تجربة' : 'Nour Demo',
          email: 'nour@demo.local',
          initials: 'ND',
          role,
          preferred_locale: locale,
        },
        role,
        permissions: {},
        active_workspace: role ? workspace : null,
        workspaces: role ? [workspace] : [],
        pending_invitations_count: 1,
        branding: {
          product_name: 'Fonex Omni',
          primary_color: '#0C646E',
          primary_dark_color: '#0B464B',
          accent_color: '#1AB296',
        },
      },
      'GET /members': {
        members: [
          {
            user_id: 10,
            name: ar ? 'نور تجربة' : 'Nour Demo',
            email: 'nour@demo.local',
            role: 'admin',
            initials: 'ND',
            last_activity_at: null,
          },
        ],
      },
      'GET /invitations': {
        invitations: [
          invitation(1, ar ? 'سارة تجربة' : 'Sara Demo', 'pending'),
          invitation(2, ar ? 'علي تجربة' : 'Ali Demo', 'expired', 'supervisor'),
          invitation(3, ar ? 'منى تجربة' : 'Mona Demo', 'accepted', 'admin'),
          invitation(4, ar ? 'عمر تجربة' : 'Omar Demo', 'rejected', 'collaborator'),
        ],
        meta: { total: 60, page: 1, per_page: 25 },
      },
      'POST /invitations': {
        invitation: invitation(5, 'New Demo', 'pending'),
        email_sent: false,
        link: LINK,
      },
      'GET /me/invitations': {
        invitations: [
          {
            id: 7,
            workspace_name: workspace.name,
            role: 'agent',
            state: 'pending',
            inviter_name: ar ? 'هدى تجربة' : 'Huda Demo',
            created_at: '2026-12-25T10:00:00Z',
          },
        ],
      },
      'POST /invitation-links/look': { account },
    };
    if (key in answers) return route.fulfill({ json: answers[key] });
    return route.fulfill({ json: {} });
  });
}

async function signIn(page: Page, locale: Locale, signedIn = true) {
  await page.addInitScript(
    ([lang, session]) => {
      window.localStorage.setItem('fonex_omni_locale', lang as string);
      if (!session) return;
      const authority = `${window.location.origin}/auth/realms/fonex-omni`;
      window.sessionStorage.setItem(
        `oidc.user:${authority}:omni-web`,
        JSON.stringify({
          access_token: 'e2e-mock-token',
          token_type: 'Bearer',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          profile: { sub: 'sub-p12', email: 'nour@demo.local', name: 'Nour Demo' },
        })
      );
    },
    [locale, signedIn] as const
  );
}

for (const locale of ['en', 'ar'] as const) {
  test.describe(`Invitations (${locale})`, () => {
    test('an Admin sees who was invited, and gets the link when there is no e-mail', async ({ page }) => {
      await signIn(page, locale);
      await mockApi(page, { locale, role: 'admin' });

      await page.goto('organization/users');
      await expect(page.getByText('nour@demo.local').first()).toBeVisible();
      await shot(page, `users-${locale}`);
      await page.getByRole('button', { name: locale === 'ar' ? 'الدعوات' : 'Invitations' }).click();

      await expect(page.getByTestId('invitations-view')).toBeVisible();
      await expect(page.getByText('guest4@demo.local')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      await noHorizontalScroll(page);
      await page.getByTestId('invitation-menu-1').click();
      await expect(page.getByRole('menuitem')).toHaveCount(3);
      await shot(page, `invitations-${locale}`);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: locale === 'ar' ? 'دعوة مستخدمين' : 'Invite Users' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type="email"]').fill('guest5@demo.local');
      await dialog.locator('input[type="text"]').first().fill('New Demo');
      await dialog.getByRole('radio').nth(2).check({ force: true });
      await shot(page, `invite-dialog-${locale}`);
      await dialog.locator('button[type="submit"]').click();
      await expect(dialog.locator('#invitation-link')).toHaveValue(LINK);
      await shot(page, `invite-link-${locale}`);
    });

    test('the Invitations page fits a phone', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await signIn(page, locale);
      await mockApi(page, { locale, role: 'admin' });
      await page.goto('organization/users/invitations');
      await expect(page.getByText('guest1@demo.local')).toBeVisible();
      const collapse = page.getByTestId('sidebar-collapse-btn');
      if ((await collapse.getAttribute('aria-expanded')) === 'true') await collapse.click();
      await noHorizontalScroll(page);
      await shot(page, `invitations-phone-${locale}`);
    });

    test('someone without a workspace sees their invitations', async ({ page }) => {
      await signIn(page, locale);
      await mockApi(page, { locale, role: null });
      await page.goto('workspaces/invitations');
      await expect(page.getByText(locale === 'ar' ? 'شركة النيل' : 'Nile Demo').first()).toBeVisible();
      await noHorizontalScroll(page);
      await shot(page, `my-invitations-${locale}`);
    });

    test('the link page takes the token out of the address and asks for a password', async ({ page }) => {
      await signIn(page, locale, false);
      await mockApi(page, { locale, role: null });
      await page.goto(`invitation#${TOKEN}`);
      await expect(page.locator('input[type="password"]')).toHaveCount(2);
      expect(page.url()).not.toContain(TOKEN);
      await noHorizontalScroll(page);
      await shot(page, `link-page-${locale}`);
    });
  });
}
