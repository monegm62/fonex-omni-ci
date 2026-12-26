import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { cleanDescription } from '@/lib/descriptionHtml';
import { CreateTicketModal } from '@/modules/inbox/CreateTicketModal';
import { TICKET_FILES } from '@/modules/tickets/ticketFiles';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

const PICTURE = '/rails/active_storage/blobs/redirect/abc-1/clip.png';

describe('the text of a ticket', () => {
  it('keeps the formatting and nothing that can run', () => {
    expect(cleanDescription('<p>One <b>bold</b></p><ul><li>a</li></ul>')).toBe('<p>One <b>bold</b></p><ul><li>a</li></ul>');
    const bad = cleanDescription(
      '<p onclick="x()">Hi<script>x()</script><img src="x" onerror="x()"><a href="javascript:x()">go</a></p><iframe src="about:blank"></iframe><svg onload="x()"></svg>'
    );
    expect(bad).toBe('<p>Hi<a>go</a></p>');
    expect(cleanDescription('<img src="https://evil.test/a.png">')).toBe('');
    expect(cleanDescription(`<img src="${PICTURE}" alt="clip" width="9">`)).toBe(`<p><img src="${PICTURE}" alt="clip"></p>`);
  });

  it('puts every line in its own paragraph, as the public API reads it', () => {
    expect(cleanDescription('first<div>second</div><div>third</div>')).toBe('<p>first</p><p>second</p><p>third</p>');
    expect(cleanDescription('<p>old\nplain text</p>\n<ul><li>x</li></ul>')).toBe('<p>old<br>plain text</p><ul><li>x</li></ul>');
    expect(cleanDescription('<div>a<div>b</div></div>c')).toBe('<p>a</p><p>b</p><p>c</p>');
    expect(cleanDescription('<img src="/rails/active_storage/blobs/redirect/%2e%2e/%2e%2e/x.png">')).toBe('');
    for (const nothing of ['', '<br>', '<p><br></p>', '  ']) expect(cleanDescription(nothing)).toBe('');
  });
});

describe('writing it', () => {
  beforeEach(() => {
    setAppLocale('en');
    useAuthStore.setState({ initialized: true, isAuthenticated: true, role: 'admin' });
    // happy-dom has no editing commands: this one adds at the end.
    document.execCommand = vi.fn((command: string, _ui?: boolean, value?: string) => {
      const box = screen.queryByTestId('ticket-form-description') ?? screen.queryByTestId('ticket-description-input');
      if (command === 'insertHTML') box?.insertAdjacentHTML('beforeend', value ?? '');
      return true;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows an old ticket as text, without its code', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockRejectedValue(new Error('none'));
    vi.spyOn(api, 'listContacts').mockResolvedValue({ contacts: [], meta: { total: 0, page: 1, per_page: 50 } } as never);
    vi.spyOn(api, 'getTicket').mockResolvedValue({
      ticket: { id: 5, subject: 'Late', display_number: 'TKT-5', description_html: '<p>Order <b>4012</b></p><script>x()</script>', attachments: [], can_edit: true },
    } as never);
    const update = vi.spyOn(api, 'updateTicket').mockResolvedValue({} as never);
    renderAppRouter(['/service-desk/ticketing/5']);

    const box = await screen.findByTestId('ticket-form-description');
    expect(box.textContent).toBe('Order 4012');
    expect(box.innerHTML).not.toContain('script');
    fireEvent.click(screen.getByTestId('btn-ticket-form-submit'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ description_html: '<p>Order <b>4012</b></p>' });
  });

  it('does not offer an empty form when the ticket could not be read', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockRejectedValue(new Error('none'));
    vi.spyOn(api, 'listContacts').mockRejectedValue(new Error('none'));
    vi.spyOn(api, 'getTicket').mockRejectedValue(new Error('server down'));
    renderAppRouter(['/service-desk/ticketing/5']);
    expect(await screen.findByTestId('load-failed')).toBeInTheDocument();
    expect(screen.queryByTestId('btn-ticket-form-submit')).not.toBeInTheDocument();
  });

  it('waits in the ticket window of a conversation until a pasted picture is there', async () => {
    let done: (value: unknown) => void = () => undefined;
    vi.spyOn(useAuthStore.getState().api, 'uploadTicketImage').mockReturnValue(new Promise((resolve) => { done = resolve; }) as never);
    const submit = vi.fn();
    render(<CreateTicketModal defaultSubject="Late" onClose={vi.fn()} onSubmit={submit} />);
    const box = screen.getByTestId('ticket-description-input');
    fireEvent.paste(box, {
      clipboardData: { items: [{ type: 'image/png', getAsFile: () => new File(['png'], 'clip.png', { type: 'image/png' }) }], getData: () => '' },
    });
    await waitFor(() => expect(screen.getByTestId('btn-submit-ticket')).toBeDisabled());
    fireEvent.submit(box.closest('form')!);
    expect(submit).not.toHaveBeenCalled();

    done({ upload: { signed_id: 's1', filename: 'clip.png', content_type: 'image/png', byte_size: 1, url: PICTURE } });
    await waitFor(() => expect(screen.getByTestId('btn-submit-ticket')).toBeEnabled());
    fireEvent.click(screen.getByTestId('btn-submit-ticket'));
    expect(submit.mock.calls[0][0]).toMatchObject({ pending_blob_signed_ids: ['s1'], description_html: expect.stringContaining(PICTURE) });
  });

  it('takes the files of the server in the ticket window of a conversation, and names the others', () => {
    const submit = vi.fn();
    render(<CreateTicketModal defaultSubject="Late" onClose={vi.fn()} onSubmit={submit} />);
    const word = new File(['x'], 'order.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    fireEvent.change(screen.getByTestId('ticket-files-input'), { target: { files: [word, new File(['x'], 'run.exe', { type: 'application/x-msdownload' })] } });
    expect(screen.getByRole('alert')).toHaveTextContent('run.exe');
    expect(screen.getByRole('alert')).toHaveTextContent('DOCX');
    fireEvent.click(screen.getByTestId('btn-submit-ticket'));
    expect(submit.mock.calls[0][0].attachments).toEqual([word]);
  });

  it('makes the chosen words bold instead of writing code, and shows a pasted picture', async () => {
    vi.spyOn(useAuthStore.getState().api, 'uploadTicketImage').mockResolvedValue({
      upload: { signed_id: 's1', filename: 'clip.png', content_type: 'image/png', byte_size: 1, url: PICTURE },
    });
    const submit = vi.fn();
    render(<CreateTicketModal defaultSubject="Late" onClose={vi.fn()} onSubmit={submit} />);
    const box = screen.getByTestId('ticket-description-input');
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(document.execCommand).toHaveBeenCalledWith('bold', false, undefined);
    expect(box.textContent).toBe('');

    box.innerHTML = '<p>See <b>this</b></p>';
    fireEvent.input(box);
    const file = new File(['png'], 'clip.png', { type: 'image/png' });
    fireEvent.paste(box, { clipboardData: { items: [{ type: 'image/png', getAsFile: () => file }], getData: () => '' } });
    await waitFor(() => expect(box.querySelector('img')).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId('btn-submit-ticket')).toBeEnabled());
    fireEvent.click(screen.getByTestId('btn-submit-ticket'));
    expect(submit.mock.calls[0][0]).toMatchObject({ pending_blob_signed_ids: ['s1'] });
    expect(submit.mock.calls[0][0].description_html).toContain('<p>See <b>this</b></p>');
    expect(submit.mock.calls[0][0].description_html).toContain(`<img src="${PICTURE}" alt="clip.png">`);
  });

  it('does not save while a picture is on its way, and says that it is', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockRejectedValue(new Error('none'));
    vi.spyOn(api, 'listContacts').mockRejectedValue(new Error('none'));
    let arrive: (value: unknown) => void = () => undefined;
    vi.spyOn(api, 'uploadTicketImage').mockImplementation(() => new Promise((resolve) => (arrive = resolve as never)));
    const create = vi.spyOn(api, 'createTicket').mockResolvedValue({} as never);
    renderAppRouter(['/service-desk/ticketing/new']);
    fireEvent.change(await screen.findByTestId('ticket-form-subject'), { target: { value: 'Late' } });
    const file = new File(['png'], 'clip.png', { type: 'image/png' });
    fireEvent.paste(screen.getByTestId('ticket-form-description'), {
      clipboardData: { items: [{ type: 'image/png', getAsFile: () => file }], getData: () => '' },
    });
    expect(screen.getByTestId('btn-ticket-form-submit')).toBeDisabled();
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
    fireEvent.submit(screen.getByTestId('btn-ticket-form-submit').closest('form')!);
    expect(create).not.toHaveBeenCalled();

    arrive({ upload: { signed_id: 's1', filename: 'clip.png', content_type: 'image/png', byte_size: 1, url: PICTURE } });
    await waitFor(() => expect(screen.getByTestId('btn-ticket-form-submit')).toBeEnabled());
    fireEvent.submit(screen.getByTestId('btn-ticket-form-submit').closest('form')!);
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect((create.mock.calls[0][0] as { description_html: string }).description_html).toContain(PICTURE);
  });

  it('takes the files that the server takes, and says why for every file it refuses', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockRejectedValue(new Error('none'));
    vi.spyOn(api, 'listContacts').mockRejectedValue(new Error('none'));
    renderAppRouter(['/service-desk/ticketing/new']);
    const picker = (await screen.findByTestId('btn-ticket-attach')).querySelector('input')!;
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
    const word = new File(['x'], 'offer.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    fireEvent.change(picker, { target: { files: [big, new File(['x'], 'run.exe', { type: 'application/x-msdownload' }), word] } });
    const error = await screen.findByTestId('ticket-form-error');
    expect(error.textContent).toMatch(/big\.pdf.* is larger than 10 MB\./);
    expect(error.textContent).toMatch(/run\.exe.* is not supported\. Supported files: PDF/);
    expect(screen.getByText('offer.docx')).toBeInTheDocument();
  });

  it('accepts exactly what the server accepts', () => {
    const ruby = readFileSync('../chatwoot/engines/omni_core/app/models/omni/ticket_attachment.rb', 'utf8');
    const server = /ALLOWED_CONTENT_TYPES = %w\[([^\]]+)\]/.exec(ruby)![1].trim().split(/\s+/);
    expect(Object.keys(TICKET_FILES).sort()).toEqual(server.sort());
  });
});
