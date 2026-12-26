import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

// Phase 7 (wayfinder #18): three per-workspace On/Off switches on Setup >
// Livechat settings, Off by default, Admin-only, explained in an (i) only.

function seed(role: 'admin' | 'supervisor') {
  useAuthStore.setState({
    accessToken: 'jwt-sw',
    initialized: true,
    isAuthenticated: true,
    role,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Switch Demo',
      email: 'switch@demo.local',
      initials: 'SD',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

// A workspace whose settings predate the switches: the GET has no switch keys.
const LEGACY_SETTINGS = {
  agent_disconnect_timeout_sec: 60,
  livechat_history_duration_min: 1440,
  show_metadata: false,
  show_aggregated_sessions: false,
  show_all_filters: true,
  filter_by_assigned_workgroup: false,
  default_handover_timeout_sec: 60,
};

function mockApi(livechatSettings: Record<string, unknown> = LEGACY_SETTINGS) {
  const patches: Array<Record<string, unknown>> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.endsWith('/livechat-settings') && method === 'GET') {
      return new Response(
        JSON.stringify({ livechat_settings: livechatSettings, not_ready_reasons: [], labels: [] }),
        { status: 200 }
      );
    }
    if (url.endsWith('/livechat-settings') && method === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      patches.push(body);
      return new Response(
        JSON.stringify({ livechat_settings: { ...livechatSettings, ...body }, not_ready_reasons: [], labels: [] }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  return patches;
}

const ROWS = [
  { testId: 'toggle-agent-assist', title: 'Agent Assist' },
  { testId: 'toggle-voice-note-transcription', title: 'Voice-note transcription' },
  { testId: 'toggle-mask-personal-data', title: 'Mask personal data' },
];

describe('Livechat settings — workspace On/Off switches (wayfinder #18)', () => {
  beforeEach(() => {
    setAppLocale('en');
  });

  it('shows the three switches Off, each titled exactly, explained only in an (i)', async () => {
    seed('admin');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const group = await screen.findByTestId('workspace-switches-section');
    for (const row of ROWS) {
      const toggle = within(group).getByTestId(row.testId);
      expect(toggle).toHaveAttribute('role', 'switch');
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(toggle).toHaveAccessibleName(row.title);
      expect(toggle).toBeEnabled();

      const rowEl = within(group).getByTestId(`${row.testId}-row`);
      // Nothing written under the title: the row's only text is the title itself.
      expect(rowEl).toHaveTextContent(new RegExp(`^${row.title}$`));
      const info = within(rowEl).getByTestId(`${row.testId}-info`);
      expect(info).toHaveAccessibleName(/\S/);
      expect(info.getAttribute('aria-label')).not.toBe(row.title);
    }
    expect(screen.getByTestId('save-livechat-settings-btn')).toBeDisabled();
  });

  it('lets an Admin turn a switch on and save it with the page-level Save Changes', async () => {
    const user = userEvent.setup();
    seed('admin');
    const patches = mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const toggle = await screen.findByTestId('toggle-voice-note-transcription');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    const save = screen.getByTestId('save-livechat-settings-btn');
    expect(save).toHaveTextContent('Save Changes');
    expect(save).toBeEnabled();

    await user.click(save);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ voice_note_transcription_enabled: true });
    // Only the switch the Admin changed is sent.
    expect(patches[0]).not.toHaveProperty('agent_assist_enabled');
    expect(patches[0]).not.toHaveProperty('mask_personal_data_enabled');
    await waitFor(() => expect(save).toBeDisabled());
  });

  it("never sends an unchanged switch, so saving another field cannot undo someone else's switch", async () => {
    const user = userEvent.setup();
    seed('admin');
    const patches = mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    await screen.findByTestId('toggle-agent-assist');
    await user.click(screen.getByTestId('toggle-show-metadata'));
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ show_metadata: true });
    // An Admin who did not touch the workgroup limit never sends it (another Admin may have set it).
    expect(patches[0]).not.toHaveProperty('filter_by_assigned_workgroup');
    expect(patches[0]).not.toHaveProperty('agent_assist_enabled');
    expect(patches[0]).not.toHaveProperty('voice_note_transcription_enabled');
    expect(patches[0]).not.toHaveProperty('mask_personal_data_enabled');
  });

  it('does not send a switch turned on and back off before saving', async () => {
    const user = userEvent.setup();
    seed('admin');
    const patches = mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const assist = await screen.findByTestId('toggle-agent-assist');
    await user.click(assist);
    await user.click(assist);
    await user.click(screen.getByTestId('toggle-mask-personal-data'));
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ mask_personal_data_enabled: true });
    expect(patches[0]).not.toHaveProperty('agent_assist_enabled');
  });

  it('shows a Supervisor the stored values read-only and never sends the switches', async () => {
    const user = userEvent.setup();
    seed('supervisor');
    const patches = mockApi({ ...LEGACY_SETTINGS, agent_assist_enabled: true });
    renderAppRouter(['/setup/livechat-settings']);

    const assist = await screen.findByTestId('toggle-agent-assist');
    await waitFor(() => expect(assist).toHaveAttribute('aria-checked', 'true'));
    for (const row of ROWS) expect(screen.getByTestId(row.testId)).toBeDisabled();
    // The workgroup limit binds supervisors: they see it and cannot change it.
    expect(screen.getByTestId('toggle-filter-by-assigned-workgroup')).toBeDisabled();

    await user.click(screen.getByTestId('toggle-show-metadata'));
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ show_metadata: true });
    expect(patches[0]).not.toHaveProperty('filter_by_assigned_workgroup');
    expect(patches[0]).not.toHaveProperty('agent_assist_enabled');
    expect(patches[0]).not.toHaveProperty('voice_note_transcription_enabled');
    expect(patches[0]).not.toHaveProperty('mask_personal_data_enabled');
  });

  it('uses the owner-approved heading and (i) wording in English', async () => {
    seed('admin');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const group = await screen.findByTestId('workspace-switches-section');
    expect(within(group).getByRole('heading', { level: 2 })).toHaveTextContent('AI & PRIVACY');
    expect(within(group).getByTestId('toggle-agent-assist-info')).toHaveAccessibleName(
      'Suggests replies to agents during live conversations.'
    );
    expect(within(group).getByTestId('toggle-voice-note-transcription-info')).toHaveAccessibleName(
      "Transcribes customers' WhatsApp voice notes into text in the conversation."
    );
    expect(within(group).getByTestId('toggle-mask-personal-data-info')).toHaveAccessibleName(
      'Masks personal data, such as phone numbers and email addresses, before messages are sent to the AI model or written to logs.'
    );
  });

  it('uses the owner-approved heading, titles and (i) wording in Arabic', async () => {
    seed('admin');
    setAppLocale('ar');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const group = await screen.findByTestId('workspace-switches-section');
    expect(within(group).getByRole('heading', { level: 2 })).toHaveTextContent('الذكاء الاصطناعي والخصوصية');
    expect(within(group).getByTestId('toggle-agent-assist')).toHaveAccessibleName('المساعد الذكي');
    expect(within(group).getByTestId('toggle-agent-assist-info')).toHaveAccessibleName(
      'يقترح ردودًا على الوكلاء أثناء المحادثات المباشرة.'
    );
    expect(within(group).getByTestId('toggle-voice-note-transcription-info')).toHaveAccessibleName(
      'يحوّل الرسائل الصوتية من العملاء على واتساب إلى نص داخل المحادثة.'
    );
    expect(within(group).getByTestId('toggle-mask-personal-data-info')).toHaveAccessibleName(
      'يُخفي البيانات الشخصية، مثل أرقام الهواتف وعناوين البريد الإلكتروني، قبل إرسال الرسائل إلى نموذج الذكاء الاصطناعي أو تسجيلها في السجلات.'
    );
  });

  it('renders the titles in Arabic', async () => {
    seed('admin');
    setAppLocale('ar');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const group = await screen.findByTestId('workspace-switches-section');
    expect(within(group).getByTestId('toggle-agent-assist')).not.toHaveAccessibleName('Agent Assist');
    expect(group).not.toHaveTextContent(/Agent Assist|Voice-note transcription|Mask personal data/);
  });
});

describe('Livechat settings — Visibility & Metadata rows explain in an (i), never under the title', () => {
  beforeEach(() => {
    setAppLocale('en');
  });

  const VISIBILITY_ROWS = [
    { testId: 'toggle-show-metadata', title: 'Show metadata', info: 'Display technical metadata in the interface.' },
    {
      testId: 'toggle-show-aggregated-sessions',
      title: 'Show aggregated sessions',
      info: 'Combine multiple sessions from the same user.',
    },
    {
      testId: 'toggle-show-all-filters',
      title: 'Show all filters',
      info: 'Allow agents to see all Agent Desktop filter options.',
    },
    {
      testId: 'toggle-filter-by-assigned-workgroup',
      title: 'Filter by assigned workgroup',
      info: 'Restrict agents and supervisors to only their assigned workgroups.',
    },
  ];

  it('shows each title alone with its reference sentence in the (i)', async () => {
    seed('admin');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const section = await screen.findByTestId('visibility-metadata-section');
    for (const row of VISIBILITY_ROWS) {
      const rowEl = within(section).getByTestId(`${row.testId}-row`);
      expect(rowEl).toHaveTextContent(new RegExp(`^${row.title}$`));
      expect(within(rowEl).getByTestId(`${row.testId}-info`)).toHaveAccessibleName(row.info);
      const toggle = within(rowEl).getByTestId(row.testId);
      expect(toggle).toHaveAttribute('role', 'switch');
      expect(toggle).toHaveAccessibleName(row.title);
    }
    expect(section).not.toHaveTextContent(/Display technical metadata/);
  });

  it('also explains the two General Configuration fields in an (i), nothing under them', async () => {
    seed('admin');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const page = await screen.findByTestId('livechat-settings-page');
    expect(screen.getByTestId('input-disconnect-timeout-info')).toHaveAccessibleName(
      'Seconds before an agent is marked as disconnected.'
    );
    expect(screen.getByTestId('input-history-duration-info')).toHaveAccessibleName(
      'Retention period for chat history in minutes.'
    );
    expect(page).not.toHaveTextContent(/Seconds before an agent|Retention period for chat history/);
  });
});

// Wayfinder #28: Mask card numbers, a sub-switch under Mask personal data, independent of it,
// On by default. Title and (i) text are provisional wording.
describe('Livechat settings — Mask card numbers sub-switch (wayfinder #28)', () => {
  beforeEach(() => {
    setAppLocale('en');
  });

  it('sits right under Mask personal data, On by default, explained only in an (i)', async () => {
    seed('admin');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const group = await screen.findByTestId('workspace-switches-section');
    const toggle = within(group).getByTestId('toggle-mask-card-numbers');
    expect(toggle).toHaveAccessibleName('Mask card numbers');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    const row = within(group).getByTestId('toggle-mask-card-numbers-row');
    expect(row).toHaveTextContent(/^Mask card numbers$/);
    expect(within(row).getByTestId('toggle-mask-card-numbers-info')).toHaveAccessibleName(
      'Masks card numbers before messages are sent to the AI model or written to logs, even when Mask personal data is Off.'
    );
    const parent = within(group).getByTestId('toggle-mask-personal-data-row');
    expect(parent.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('save-livechat-settings-btn')).toBeDisabled();
  });

  it('lets an Admin turn it off on its own; only that switch is sent', async () => {
    const user = userEvent.setup();
    seed('admin');
    const patches = mockApi({ ...LEGACY_SETTINGS, mask_card_numbers_enabled: true });
    renderAppRouter(['/setup/livechat-settings']);

    const toggle = await screen.findByTestId('toggle-mask-card-numbers');
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    await user.click(toggle);
    expect(screen.getByTestId('toggle-mask-personal-data')).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ mask_card_numbers_enabled: false });
    expect(patches[0]).not.toHaveProperty('mask_personal_data_enabled');
  });

  it('is read-only for a Supervisor and never sent', async () => {
    const user = userEvent.setup();
    seed('supervisor');
    const patches = mockApi({ ...LEGACY_SETTINGS, mask_card_numbers_enabled: false });
    renderAppRouter(['/setup/livechat-settings']);

    const toggle = await screen.findByTestId('toggle-mask-card-numbers');
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(toggle).toBeDisabled();
    await user.click(screen.getByTestId('toggle-show-metadata'));
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).not.toHaveProperty('mask_card_numbers_enabled');
  });

  it('has the provisional Arabic title and (i)', async () => {
    seed('admin');
    setAppLocale('ar');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const group = await screen.findByTestId('workspace-switches-section');
    expect(within(group).getByTestId('toggle-mask-card-numbers')).toHaveAccessibleName('إخفاء أرقام البطاقات');
    expect(within(group).getByTestId('toggle-mask-card-numbers-info')).toHaveAccessibleName(
      'يُخفي أرقام البطاقات قبل إرسال الرسائل إلى نموذج الذكاء الاصطناعي أو تسجيلها في السجلات، حتى لو كان إخفاء البيانات الشخصية مقفولًا.'
    );
  });
});
