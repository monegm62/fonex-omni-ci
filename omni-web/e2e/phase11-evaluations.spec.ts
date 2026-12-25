import { expect, test, type Page } from '@playwright/test';

/** Phase 11 Q4 (AI evaluation): blind calibration before/after, list with names, employee view,
 * direct-URL isolation, EN/AR, RTL, 1536 px & 375 px overflow checks. */
const SHOTS = process.env.Q11_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const ALL_SEVEN_IDS = [
  'greeting',
  'understanding',
  'clarifying_questions',
  'accuracy',
  'tone_empathy',
  'clear_language',
  'next_step_closing',
] as const;

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - doc.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function collapseSidebarForMobile(page: Page) {
  await page.setViewportSize({ width: 375, height: 812 });
  const collapseBtn = page.getByTestId('sidebar-collapse-btn');
  if ((await collapseBtn.getAttribute('aria-expanded')) === 'true') {
    await collapseBtn.click();
    await page.waitForTimeout(250);
  }
  await noHorizontalScroll(page);
}

async function seedEvalSession(
  page: Page,
  { locale = 'en', role = 'supervisor' }: { locale?: 'en' | 'ar'; role?: 'supervisor' | 'agent' }
) {
  await page.addInitScript((lang) => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('fonex_omni_locale', lang);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-eval-e2e', email: 'eval@demo.test', name: 'Demo User' },
      })
    );
  }, locale);

  const members = [
    { user_id: 201, name: locale === 'ar' ? 'نادية فؤاد' : 'Nadia Fouad', email: 'nadia@demo.test' },
    { user_id: 202, name: locale === 'ar' ? 'طارق سالم' : 'Tarek Salem', email: 'tarek@demo.test' },
  ];

  const blindEval = {
    id: 41,
    conversation_id: 501,
    display_id: 10501,
    agent_user_id: 201,
    is_own: false,
    blind_review: true,
    rubric_version: 'v1',
    model: null,
    status: 'pending_review',
    ai_score: null,
    effective_score: null,
    has_pending_critical: false,
    has_confirmed_critical: false,
    human_reviewed: false,
    agreement_pct: null,
    released_at: null,
    dispute_status: null,
    created_at: '2026-12-23T02:00:00Z',
    ai_criteria: [],
    human_criteria: null,
    active_criteria: ALL_SEVEN_IDS.map((cid) => ({
      id: cid,
      result: '',
      reason: '',
      evidence_message_ids: [],
    })),
    critical_flags: [],
    went_well: [],
    to_improve: [],
    evidence_quotes: {},
    dispute_comment: null,
    disputed_at: null,
    dispute_resolution_note: null,
  };

  const reviewedEval = {
    ...blindEval,
    blind_review: false,
    model: 'claude-sonnet-5',
    ai_score: 88.5,
    effective_score: 88.5,
    human_reviewed: true,
    agreement_pct: 85.7,
    ai_criteria: ALL_SEVEN_IDS.map((cid) => ({
      id: cid,
      result: cid === 'tone_empathy' ? 'partly' : 'met',
      reason: locale === 'ar' ? 'تقييم الذكاء الاصطناعي للمعيار.' : 'AI assessment for this criterion.',
      evidence_message_ids: [11],
    })),
    active_criteria: ALL_SEVEN_IDS.map((cid) => ({
      id: cid,
      result: cid === 'tone_empathy' ? 'partly' : 'met',
      reason: locale === 'ar' ? 'تحية مهذبة ورد واضح.' : 'Polite greeting and clear answer.',
      evidence_message_ids: [11],
    })),
    went_well: [
      {
        text: locale === 'ar' ? 'ترحيب واضح وسريع.' : 'Clear and prompt greeting.',
        evidence_message_ids: [11],
      },
    ],
    to_improve: [
      {
        text: locale === 'ar' ? 'توضيح وقت المتابعة.' : 'State follow-up timeframe.',
        suggestion:
          locale === 'ar'
            ? 'اذكر الموعد المتوقع للرد القادم.'
            : 'Include when the customer will hear back.',
        evidence_message_ids: [11],
      },
    ],
    evidence_quotes: {
      '11': {
        id: 11,
        role: 'scored_agent',
        content:
          locale === 'ar'
            ? 'أهلاً بحضرتك يا فندم، هراجع الطلب حالاً.'
            : 'Hello! I am checking your order right away.',
      },
    },
  };

  const employeeOwnEval = {
    id: 42,
    conversation_id: 502,
    display_id: 10502,
    agent_user_id: 201,
    is_own: true,
    rubric_version: 'v1',
    status: 'released',
    effective_score: 88.5,
    released_at: '2026-12-23T08:00:00Z',
    dispute_status: null,
    created_at: '2026-12-23T02:00:00Z',
    active_criteria: reviewedEval.active_criteria.slice(0, 3),
    critical_flags: [],
    went_well: reviewedEval.went_well,
    to_improve: reviewedEval.to_improve,
    evidence_quotes: reviewedEval.evidence_quotes,
    dispute_comment: null,
    disputed_at: null,
    dispute_resolution_note: null,
  };

  let savedBlind = false;

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/omni\/v1/, '');
    if (path === '/me') {
      return route.fulfill({
        json: {
          user: { id: role === 'agent' ? 201 : 101, email: 'eval@demo.test', name: 'Demo User' },
          role,
          active_workspace: { id: 1, name: 'Acme Demo', role },
          workspaces: [{ id: 1, name: 'Acme Demo', role }],
          branding: { product_name: 'Fonex Omni' },
          preferred_locale: locale,
        },
      });
    }
    if (path === '/workspaces') {
      return route.fulfill({ json: { workspaces: [{ id: 1, name: 'Acme Demo', role }] } });
    }
    if (path === '/livechat-settings') {
      return route.fulfill({
        json: { livechat_settings: { ai_evaluation_enabled: true } },
      });
    }
    if (path === '/workspace-members') {
      if (role === 'agent') {
        return route.fulfill({ status: 403, json: { error: 'forbidden' } });
      }
      return route.fulfill({ json: { members } });
    }
    return route.fulfill({ json: {} });
  });

  await page.route('**/ai/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/ai\/v1/, '');
    const method = route.request().method();
    if (path === '/evaluations/summary') {
      return route.fulfill({
        json: {
          rubric_version: 'v1',
          calibrated: false,
          scores_hidden: true,
          human_reviewed_count: savedBlind ? 15 : 14,
          required_reviewed_count: 20,
          agreement_pct: 89.5,
          required_agreement_pct: 80,
          pending_review_count: 2,
          released_count: 14,
          open_disputes_count: 0,
          average_score: null,
          by_criterion: [],
          by_agent: [],
        },
      });
    }
    if (path === '/evaluations') {
      return route.fulfill({
        json: {
          items: role === 'agent' ? [employeeOwnEval] : [savedBlind ? reviewedEval : blindEval],
          role,
          calibrated: false,
        },
      });
    }
    if (path === '/evaluations/41' && method === 'GET') {
      return route.fulfill({ json: savedBlind ? reviewedEval : blindEval });
    }
    if (path === '/evaluations/41/review' && method === 'PATCH') {
      savedBlind = true;
      return route.fulfill({ json: reviewedEval });
    }
    if (path === '/evaluations/42' && method === 'GET') {
      return route.fulfill({ json: employeeOwnEval });
    }
    if (path === '/evaluations/999') {
      return route.fulfill({ status: 404, json: { detail: 'Evaluation not found' } });
    }
    return route.fulfill({ json: {} });
  });
}

for (const locale of ['en', 'ar'] as const) {
  test(`Q4 Supervisor list with names, blind review before and after saving (${locale})`, async ({
    page,
  }) => {
    await seedEvalSession(page, { locale, role: 'supervisor' });
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/service-desk/evaluations');
    await expect(page.getByTestId('evaluations-calibration-card')).toBeVisible();
    await expect(page.getByTestId('evaluation-open-41')).toContainText(
      locale === 'ar' ? 'نادية فؤاد' : 'Nadia Fouad'
    );
    await shot(page, `q4-evaluations-list-1536-${locale}`);

    // Open empty blind review before calibration.
    await page.getByTestId('evaluation-open-41').click();
    await expect(page.getByTestId('blind-review-badge')).toBeVisible();
    await expect(page.getByTestId('blind-review-info')).toBeVisible();
    await expect(page.getByTestId('evaluation-save-review-btn')).toBeDisabled();
    await shot(page, `q4-blind-before-1536-${locale}`);

    await collapseSidebarForMobile(page);
    await shot(page, `q4-blind-before-375-${locale}`);

    // Back to 1536 px, fill all 7 criteria, save -> AI answers appear next to supervisor's.
    await page.setViewportSize({ width: 1536, height: 864 });
    for (const cid of ALL_SEVEN_IDS) {
      await page.getByTestId(`criterion-select-${cid}`).selectOption('met');
    }
    await expect(page.getByTestId('evaluation-save-review-btn')).toBeEnabled();
    await page.getByTestId('evaluation-save-review-btn').click();
    await expect(page.getByTestId('ai-comparison-greeting')).toBeVisible();
    await shot(page, `q4-review-after-1536-${locale}`);

    await collapseSidebarForMobile(page);
    await shot(page, `q4-review-after-375-${locale}`);
  });

  test(`Q4 Employee own released view (${locale})`, async ({ page }) => {
    await seedEvalSession(page, { locale, role: 'agent' });
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/service-desk/evaluations/42');
    await expect(page.getByTestId('evaluation-effective-score')).toContainText('88.5%');
    await expect(page.getByTestId('evaluation-dispute-input')).toBeVisible();
    await expect(page.getByTestId('evaluation-release-btn')).toHaveCount(0);
    await shot(page, `q4-employee-own-1536-${locale}`);

    await collapseSidebarForMobile(page);
    await shot(page, `q4-employee-own-375-${locale}`);
  });
}

test('Q4 Agent cannot open another employee evaluation by direct URL', async ({ page }) => {
  await seedEvalSession(page, { locale: 'en', role: 'agent' });
  await page.setViewportSize({ width: 1536, height: 864 });
  await page.goto('/app/service-desk/evaluations/999');
  await expect(page.getByTestId('evaluation-not-found')).toBeVisible();
  await expect(page.getByTestId('evaluation-detail-view')).toHaveCount(0);
});
