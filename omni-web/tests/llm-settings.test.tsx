import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

const LAZY = { timeout: 15_000 };
const PATH = '/ai/v1/admin/llm-settings';
const MODELS = {
  items: [
    { id: 'other-model', name: 'Other Model' },
    { id: 'demo-model', name: 'Demo Model' },
  ],
  default: 'other-model',
  error: null,
};
const KEY_SAVED = 'Saved — leave blank to keep';

function seed(role: 'admin' | 'supervisor' = 'admin') {
  useAuthStore.setState({
    accessToken: 'jwt-p7',
    initialized: true,
    isAuthenticated: true,
    role,
    selectedWorkspaceId: 100,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Admin Demo',
      email: 'admin@demo.local',
      initials: 'AD',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo', csat_goal_pct: 80 },
  });
}

const STORED = {
  chat_provider: 'anthropic',
  chat_model: 'demo-model',
  chat_base_url: null,
  chat_api_key: { configured: true, last4: 'a1b2' },
  embedding_provider: null,
  embedding_model: null,
  embedding_base_url: null,
  embedding_api_key: { configured: false, last4: null },
  embedding_dims: 1536,
  per_conversation_cost_cap_cents: 50,
  monthly_cost_cap_cents: 0,
};

/** What GET returns for a workspace with nothing saved yet (production). */
const EMPTY = {
  chat_provider: null,
  chat_model: '',
  chat_api_key: { configured: false, last4: null },
  embedding_provider: null,
  embedding_api_key: { configured: false, last4: null },
  embedding_dims: 1536,
  per_conversation_cost_cap_cents: 50,
  monthly_cost_cap_cents: 0,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function mockFetch(get: () => Response, put?: (body: unknown) => Response, models: unknown = MODELS) {
  const asked: unknown[] = [];
  const puts: unknown[] = [];
  const gets: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === `${PATH}/models`) {
      asked.push(JSON.parse(String(init?.body)));
      return json(models);
    }
    if (url.pathname !== PATH) return json({ workspaces: [] });
    if (init?.method === 'PUT') {
      const body: unknown = JSON.parse(String(init.body));
      puts.push(body);
      return put ? put(body) : json(STORED);
    }
    gets.push(url.pathname);
    return get();
  });
  return { puts, gets, asked };
}

async function openCard() {
  renderAppRouter(['/account-settings']);
  return screen.findByTestId('llm-settings-card', {}, LAZY);
}

beforeEach(() => {
  setAppLocale('en');
  seed();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Account Settings — AI provider', () => {
  it('shows the stored settings and never the key; a blank key is not sent', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(STORED));
    await openCard();
    const model = await screen.findByLabelText('Model');
    expect(model).toHaveValue('demo-model');
    const key = screen.getByLabelText('API Key');
    expect(key).toHaveValue('');
    expect(key).toHaveAttribute('type', 'password');
    expect(key).toHaveAttribute('placeholder', KEY_SAVED);
    expect(screen.queryByText(/a1b2/)).toBeNull();

    await user.selectOptions(model, await screen.findByRole('option', { name: 'Other Model' }));
    await user.click(screen.getByTestId('llm-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      chat_provider: 'anthropic',
      chat_model: 'other-model',
      chat_base_url: null,
      embedding_provider: null,
      embedding_model: null,
      embedding_base_url: null,
      per_conversation_cost_cap_cents: 50,
      monthly_cost_cap_cents: 0,
    });
  });

  it('turns the nightly sales analysis on and off, and leaves it alone on an older server', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json({ ...STORED, sales_analysis: false }), () => json({ ...STORED, sales_analysis: true }));
    await openCard();
    const toggle = await screen.findByRole('switch', { name: 'Sales Insights' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByTestId('llm-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ sales_analysis: true });
    cleanup();
    mockFetch(() => json(STORED));
    await openCard();
    await screen.findByLabelText('Model');
    expect(screen.queryByRole('switch', { name: 'Sales Insights' })).toBeNull();
  });

  it('turns the catalogue enrichment on, and leaves it alone on an older server', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(
      () => json({ ...STORED, catalog_enrichment: false }),
      () => json({ ...STORED, catalog_enrichment: true })
    );
    await openCard();
    const toggle = await screen.findByRole('switch', { name: 'Catalogue enrichment' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByTestId('llm-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ catalog_enrichment: true });
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Catalogue enrichment' })).toBeChecked());
    cleanup();
    mockFetch(() => json(STORED));
    await openCard();
    await screen.findByLabelText('Model');
    expect(screen.queryByRole('switch', { name: 'Catalogue enrichment' })).toBeNull();
  });

  it('states the maximum of a cost cap that is too high', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(STORED));
    await openCard();
    const cap = await screen.findByLabelText('Cost cap per conversation ($)');
    expect(cap).toHaveValue(0.5);
    await user.clear(cap);
    await user.type(cap, '2000');
    await user.click(screen.getByTestId('llm-save'));
    expect(cap).toHaveAccessibleDescription('Enter a number up to 1000.');
    expect(puts).toHaveLength(0);
  });

  it('sends a typed key once and clears the field', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(STORED));
    await openCard();
    const key = await screen.findByLabelText('API Key');
    await user.type(key, 'test-key-value');
    await user.click(screen.getByTestId('llm-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ chat_api_key: 'test-key-value' });
    await waitFor(() => expect(screen.getByLabelText('API Key')).toHaveValue(''));
  });

  it('a new workspace must choose a provider and a model, and an embedding provider needs a model', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(EMPTY));
    await openCard();
    const provider = await screen.findByLabelText('Provider');
    expect(provider).toHaveValue('');
    expect(screen.queryByRole('option', { name: 'Test provider' })).toBeNull();
    await user.click(screen.getByTestId('llm-save'));
    expect(screen.getByText('Provider is required')).toBeInTheDocument();
    expect(provider).toHaveFocus();
    await user.selectOptions(provider, 'openai_compatible');
    await user.selectOptions(screen.getByLabelText('Embedding provider'), 'openai');
    await user.click(screen.getByTestId('llm-save'));
    expect(screen.getAllByText('Model is required')).toHaveLength(2);
    expect(screen.getByText('Base URL is required')).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it('a saved key is not carried to another provider or address without typing it again', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(STORED));
    await openCard();
    await user.selectOptions(await screen.findByLabelText('Provider'), 'openai_compatible');
    await user.type(screen.getByLabelText('Base URL'), 'https://llm.example.test/v1');
    expect(screen.getByLabelText('API Key')).not.toHaveAttribute('placeholder', KEY_SAVED);
    await user.click(screen.getByTestId('llm-save'));
    expect(screen.getByText('API Key is required')).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it('changing the provider clears the old address, so the new key cannot be sent to it', async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ ...STORED, chat_base_url: 'https://proxy.example.test' }));
    await openCard();
    const provider = await screen.findByLabelText('Provider');
    expect(screen.getByLabelText('Base URL')).toHaveValue('https://proxy.example.test');
    await user.selectOptions(provider, 'azure_openai');
    expect(screen.getByLabelText('Base URL')).toHaveValue('');
    // OpenAI itself ignores an address: there is no field for one.
    await user.selectOptions(provider, 'openai');
    expect(screen.queryByLabelText('Base URL')).toBeNull();
  });

  it('a first save needs what the provider cannot run without: key, and the address for Azure or a local server', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(EMPTY));
    await openCard();
    await user.selectOptions(await screen.findByLabelText('Provider'), 'azure_openai');
    await user.type(screen.getByLabelText('Model'), 'demo-deployment');
    await user.selectOptions(screen.getByLabelText('Embedding provider'), 'openai_compatible');
    await user.click(screen.getByTestId('llm-save'));
    expect(screen.getAllByText('Base URL is required')).toHaveLength(2);
    expect(screen.getByText('API Key is required')).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it('switching embeddings off sends no leftover model or address', async () => {
    const user = userEvent.setup();
    const { puts } = mockFetch(() => json(STORED));
    await openCard();
    const embedding = await screen.findByLabelText('Embedding provider');
    await user.selectOptions(embedding, 'openai_compatible');
    await user.type(screen.getByLabelText('Embeddings: Base URL'), 'not-a-url');
    await user.selectOptions(embedding, '');
    await user.click(screen.getByTestId('llm-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ embedding_provider: null, embedding_model: null, embedding_base_url: null });
  });

  it('treats an answer that is not the settings as a failed read, keeping the page usable', async () => {
    mockFetch(() => json({}));
    await openCard();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByTestId('lang-btn-en')).toBeInTheDocument();
  });

  it("shows the server's sentence when it refuses the save", async () => {
    const user = userEvent.setup();
    mockFetch(
      () => json(STORED),
      () => json({ detail: 'The address must be public' }, 422)
    );
    await openCard();
    await user.click(await screen.findByTestId('llm-save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The address must be public');
  });

  it('offers no form when the settings cannot be read, only a retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    const { gets } = mockFetch(() => (fail ? json({ detail: 'x' }, 500) : json(STORED)));
    await openCard();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByTestId('llm-save')).toBeNull();
    fail = false;
    await user.click(retry);
    expect(await screen.findByTestId('llm-save')).toBeInTheDocument();
    expect(gets).toHaveLength(2);
  });

  it('lists what the provider offers now for the typed key, and preselects one', async () => {
    const user = userEvent.setup();
    const { puts, asked } = mockFetch(() => json(EMPTY));
    await openCard();
    await user.selectOptions(await screen.findByLabelText('Provider'), 'anthropic');
    // Anthropic has its own address: nothing to fill in.
    expect(screen.queryByLabelText('Base URL')).toBeNull();
    expect(asked).toHaveLength(0);
    await user.click(screen.getByLabelText('API Key'));
    await user.paste('test-key-value');
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('other-model'));
    expect(asked).toEqual([{ kind: 'chat', provider: 'anthropic', base_url: null, api_key: 'test-key-value' }]);

    const monthly = screen.getByLabelText('Monthly cost cap ($)');
    await user.clear(monthly);
    await user.type(monthly, '20.55');
    await user.click(screen.getByTestId('llm-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ chat_model: 'other-model', monthly_cost_cap_cents: 2055 });
  });

  it('never sends a typed key to another provider or to a half-typed address', async () => {
    const user = userEvent.setup();
    const { asked } = mockFetch(() => json(EMPTY));
    await openCard();
    const provider = await screen.findByLabelText('Provider');
    await user.selectOptions(provider, 'azure_openai');
    await user.type(screen.getByLabelText('API Key'), 'azure-key');
    await user.selectOptions(provider, 'openai_compatible');
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    await user.type(screen.getByLabelText('API Key'), 'local-key');
    await user.type(screen.getByLabelText('Base URL'), 'https://llm.example.te');
    await new Promise((done) => setTimeout(done, 700));
    expect(asked).toEqual([]);
    await user.type(screen.getByLabelText('Base URL'), 'st/v1');
    await user.tab();
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ base_url: 'https://llm.example.test/v1', api_key: 'local-key' });
  });

  it('coming back to the saved provider brings back its saved model', async () => {
    const user = userEvent.setup();
    mockFetch(() => json(STORED));
    await openCard();
    const provider = await screen.findByLabelText('Provider');
    await user.selectOptions(provider, 'openai');
    expect(screen.getByLabelText('Model')).toHaveValue('');
    await user.selectOptions(provider, 'anthropic');
    await screen.findByRole('option', { name: 'Other Model' });
    expect(screen.getByLabelText('Model')).toHaveValue('demo-model');
  });

  it('keeps a saved model the provider no longer lists, and never replaces it by itself', async () => {
    mockFetch(() => json({ ...STORED, chat_model: 'retired-model' }));
    await openCard();
    await screen.findByRole('option', { name: 'Demo Model' });
    expect(screen.getByLabelText('Model')).toHaveValue('retired-model');
  });

  it('says when the key is refused, and lets the name be typed when there is no list', async () => {
    mockFetch(() => json(STORED), undefined, { items: [], default: null, error: 'invalid_key' });
    await openCard();
    expect(await screen.findByText('The provider did not accept this API key.')).toBeInTheDocument();
    expect(screen.getByLabelText('Model')).toHaveAttribute('type', 'text');
    cleanup();
    mockFetch(() => json(STORED), undefined, { items: [], default: null, error: 'unavailable' });
    await openCard();
    await screen.findByText(/The model list could not be loaded/);
    expect(screen.getByLabelText('Model')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Model')).toHaveValue('demo-model');
  });

  it('is for admins only', async () => {
    seed('supervisor');
    const { gets } = mockFetch(() => json(STORED));
    renderAppRouter(['/account-settings']);
    await screen.findByTestId('lang-btn-en', {}, LAZY);
    expect(screen.queryByTestId('llm-settings-card')).toBeNull();
    expect(gets).toHaveLength(0);
  });
});
