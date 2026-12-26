import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type InboxConversationDetail, type InboxMessageItem } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { CatalogueCard } from '@/modules/catalogue/CatalogueCard';
import { CatalogueMessageCard, hasCatalogueCard } from '@/modules/catalogue/CatalogueMessageCard';
import { SendProductButton } from '@/modules/catalogue/SendProductButton';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { resetAllFeatureStores } from '@/stores/resetAllStores';
import { useUiStore } from '@/stores/ui.store';

const request = vi.fn();
const toast = vi.fn();

const off = { connected: false, enabled: false, catalog_id: null, catalog_name: null, cart_enabled: null, header_text: '' };
const on = { connected: true, enabled: false, catalog_id: '30001', catalog_name: 'Acme shop', cart_enabled: true, header_text: '' };
const products = [
  { retailer_id: 'SKU-1', name: 'Blue kettle', price: 'EGP 450.00', currency: 'EGP', availability: 'in stock' },
  { retailer_id: 'SKU-2', name: 'Red kettle', price: '470', currency: 'EGP', availability: 'in stock' },
];

const show = (node: React.ReactNode) => render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
const bodyOf = (call: number) => JSON.parse(request.mock.calls[call][1].body as string) as unknown;
const calls = (method: string) => request.mock.calls.filter(([, init]) => init?.method === method);

beforeEach(async () => {
  await setAppLocale('en');
  request.mockReset();
  toast.mockReset();
  Object.assign(useAuthStore.getState().api, { request });
  useUiStore.setState({ pushToast: toast });
});

describe('catalogue settings', () => {
  it('connects a catalogue by its id', async () => {
    const user = userEvent.setup();
    request.mockResolvedValueOnce({ catalogue: off }).mockResolvedValueOnce({ catalogue: on });
    show(<CatalogueCard channelId={7} />);

    await user.type(await screen.findByLabelText('Catalog ID'), ' 30001 ');
    await user.click(screen.getByRole('button', { name: 'Connect catalog' }));

    expect(request).toHaveBeenLastCalledWith('/channels/7/catalogue', expect.objectContaining({ method: 'PUT' }));
    expect(bodyOf(1)).toEqual({ catalog_id: '30001' });
    expect(await screen.findByText('Acme shop')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Enable catalog' })).toHaveAttribute('aria-checked', 'false');
  });

  it('says what is missing when Meta refuses', async () => {
    const user = userEvent.setup();
    request.mockResolvedValueOnce({ catalogue: off }).mockRejectedValueOnce(
      new ApiError(422, 'raw', { code: 'not_linked' }),
    );
    show(<CatalogueCard channelId={7} />);
    await user.type(await screen.findByLabelText('Catalog ID'), '30001');
    await user.click(screen.getByRole('button', { name: 'Connect catalog' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not linked to this WhatsApp account');
  });

  it('switches, saves the header and asks before disconnecting', async () => {
    const user = userEvent.setup();
    request.mockResolvedValue({ catalogue: on });
    show(<CatalogueCard channelId={7} />);

    await user.click(await screen.findByRole('switch', { name: 'Enable catalog' }));
    await user.click(screen.getByRole('switch', { name: 'Allow customers to add to cart' }));
    await user.type(screen.getByLabelText('Header'), 'Kettles');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls('PATCH').map(([, init]) => JSON.parse(init.body as string))).toEqual([
      { enabled: true },
      { cart_enabled: false },
      { header_text: 'Kettles' },
    ]);

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(calls('DELETE')).toHaveLength(0);
    await user.click(within(screen.getByTestId('catalogue-disconnect-confirm')).getByRole('button', { name: 'Disconnect' }));
    expect(calls('DELETE')).toHaveLength(1);
  });

  it('says why the settings could not be loaded', async () => {
    request.mockRejectedValueOnce(new ApiError(500, 'no settings'));
    show(<CatalogueCard channelId={7} />);
    expect(await screen.findByText('no settings')).toBeInTheDocument();
  });

  it('reports a failed save', async () => {
    const user = userEvent.setup();
    request.mockResolvedValueOnce({ catalogue: on }).mockRejectedValueOnce(new ApiError(500, 'boom'));
    show(<CatalogueCard channelId={7} />);
    await user.click(await screen.findByRole('switch', { name: 'Enable catalog' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });
});

describe('sending products', () => {
  const conv = { id: 3, can_reply: true, channel: { id: 1, product_catalog: true } } as unknown as InboxConversationDetail;
  const sent = { id: 99, content: 'x' } as unknown as InboxMessageItem;

  beforeEach(() => {
    useInboxStore.setState({ activeConversation: conv, messages: [] });
    request.mockImplementation((path: string, init?: RequestInit) =>
      Promise.resolve(init?.method === 'POST' ? { message: sent } : { source: 'catalog', products, path }),
    );
  });

  async function open() {
    const user = userEvent.setup();
    show(<SendProductButton conversationId={3} disabled={false} />);
    await user.click(screen.getByRole('button', { name: 'Send product' }));
    await screen.findByText('Blue kettle');
    return user;
  }

  it('sends one chosen product and adds the message to the thread', async () => {
    const user = await open();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Send product' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /Blue kettle/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Send product' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(request).toHaveBeenLastCalledWith('/inbox/conversations/3/products', expect.objectContaining({ method: 'POST' }));
    expect(bodyOf(request.mock.calls.length - 1)).toEqual({
      kind: 'products',
      body: '',
      header: '',
      sections: [{ title: '', retailer_ids: ['SKU-1'] }],
    });
    expect(useInboxStore.getState().messages).toEqual([sent]);
  });

  it('searches, groups several products into sections and needs a header and a text', async () => {
    const user = await open();
    await user.type(screen.getByRole('searchbox'), 'kettle{Enter}');
    expect(request).toHaveBeenLastCalledWith('/inbox/conversations/3/products?q=kettle');

    await user.click(await screen.findByRole('checkbox', { name: /Blue kettle/ }));
    await user.click(screen.getByRole('button', { name: 'Add section' }));
    await user.click(screen.getByRole('checkbox', { name: /Red kettle/ }));
    const submit = within(screen.getByRole('dialog')).getByRole('button', { name: 'Send products' });
    await user.type(screen.getByLabelText('Header'), 'Kettles');
    await user.type(screen.getByLabelText('Message'), 'Pick one');
    expect(submit).toBeDisabled();
    const titles = screen.getAllByLabelText('Section title');
    await user.type(titles[0], 'Blue');
    await user.type(titles[1], 'Red');
    await user.click(submit);

    expect(bodyOf(request.mock.calls.length - 1)).toEqual({
      kind: 'products',
      header: 'Kettles',
      body: 'Pick one',
      sections: [
        { title: 'Blue', retailer_ids: ['SKU-1'] },
        { title: 'Red', retailer_ids: ['SKU-2'] },
      ],
    });
  });

  it('takes a product out again', async () => {
    const user = await open();
    await user.click(screen.getByRole('checkbox', { name: /Blue kettle/ }));
    await user.click(screen.getByRole('button', { name: 'Remove SKU-1' }));
    expect(screen.getByRole('checkbox', { name: /Blue kettle/ })).not.toBeChecked();
  });

  it('sends the full catalogue with a text', async () => {
    const user = await open();
    const full = screen.getByRole('button', { name: 'Send full catalog' });
    expect(full).toBeDisabled();
    await user.type(screen.getByLabelText('Message'), 'Have a look');
    await user.click(full);
    expect(bodyOf(request.mock.calls.length - 1)).toEqual({ kind: 'catalogue', body: 'Have a look' });
  });

  it('shows the composer words when the window has closed', async () => {
    const user = await open();
    request.mockRejectedValueOnce(new ApiError(422, 'raw', { error: 'window_expired' }));
    await user.click(screen.getByRole('checkbox', { name: /Blue kettle/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send product' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('24-hour customer messaging window has expired');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows why the search failed', async () => {
    const user = userEvent.setup();
    request.mockRejectedValue(new ApiError(422, 'raw', { code: 'no_permission' }));
    show(<SendProductButton conversationId={3} disabled={false} />);
    await user.click(screen.getByRole('button', { name: 'Send product' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('catalog_management');
  });
});

describe('catalogue messages in the thread', () => {
  const message = (attrs: Record<string, unknown>) => ({ id: 1, content_attributes: attrs }) as unknown as InboxMessageItem;
  const order = {
    omni_order: {
      items: Array.from({ length: 7 }, (_, i) => ({ retailer_id: `SKU-${i + 1}`, quantity: 2, price: '10', currency: 'EGP' })),
      total: '140',
      currency: 'EGP',
      note: 'Deliver after 5',
      more: 3,
    },
  };

  beforeEach(() => {
    resetAllFeatureStores();
    useInboxStore.setState({ activeConversation: { id: 3, channel: { product_catalog: true } } as never });
    request.mockResolvedValue({ products });
  });

  it('knows which messages are cards', () => {
    expect(hasCatalogueCard(message({}))).toBe(false);
    expect(hasCatalogueCard(message(order))).toBe(true);
  });

  it('shows a cart with names, quantities, total and note, and the rest on request', async () => {
    const user = userEvent.setup();
    show(<CatalogueMessageCard message={message(order)} />);
    expect(screen.getByText('Order')).toBeInTheDocument();
    expect(await screen.findByText('Blue kettle')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith(expect.stringContaining('/inbox/conversations/3/products?ids=SKU-1'));
    expect(screen.getByText('Total: 140 EGP')).toBeInTheDocument();
    expect(screen.getByText('Deliver after 5')).toBeInTheDocument();
    expect(screen.queryByText('SKU-7')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View order details' }));
    expect(screen.getByText('SKU-7')).toBeInTheDocument();
    expect(screen.getByText('+3')).toBeInTheDocument();
  });

  it('asks once for the products of all the cards in a chat', async () => {
    const cart = (...ids: string[]) => message({ omni_order: { items: ids.map((id) => ({ retailer_id: id })) } });
    const cards = (
      <>
        <CatalogueMessageCard message={cart('SKU-1', 'SKU-2')} />
        <CatalogueMessageCard message={cart('SKU-2')} />
        <CatalogueMessageCard message={cart('SKU-1')} />
      </>
    );
    const { unmount } = show(cards);
    expect(await screen.findAllByText('Red kettle')).toHaveLength(2);
    unmount();
    show(cards);
    expect(screen.getAllByText('Blue kettle')).toHaveLength(2);
    expect(request.mock.calls.map(([path]) => path as string)).toEqual(['/inbox/conversations/3/products?ids=SKU-1,SKU-2']);
  });

  it('keeps the ids when names cannot be read', async () => {
    request.mockRejectedValue(new ApiError(403, 'no'));
    show(<CatalogueMessageCard message={message({ omni_order: { items: [{ retailer_id: 'SKU-9' }] } })} />);
    expect(await screen.findByText('SKU-9')).toBeInTheDocument();
  });

  it('shows a question about a product', () => {
    show(<CatalogueMessageCard message={message({ omni_referred_product: { retailer_id: 'SKU-1', question: 'Still there?' } })} />);
    expect(screen.getByText('Still there?')).toBeInTheDocument();
    expect(screen.getByText('SKU-1')).toBeInTheDocument();
  });

  it('shows what was sent, with the prices Meta gave', () => {
    const sentData = {
      omni_catalogue: {
        kind: 'products',
        header: 'Kettles',
        body: 'Pick one',
        sections: [{ title: 'Blue', items: [{ retailer_id: 'SKU-1', name: 'Blue kettle', price: 'EGP 450.00' }] }],
      },
    };
    show(<CatalogueMessageCard message={message(sentData)} />);
    for (const text of ['Kettles', 'Pick one', 'Blue', 'Blue kettle', 'EGP 450.00']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it('names a full catalogue message', () => {
    show(<CatalogueMessageCard message={message({ omni_catalogue: { kind: 'catalogue', body: 'Have a look' } })} />);
    expect(screen.getByText('Product catalog')).toBeInTheDocument();
  });
});
