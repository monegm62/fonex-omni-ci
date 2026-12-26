import type { WidgetAttachment, WidgetMessage } from './types';

/** The files of a message: a picture, or a link with the name of the file. */
export function renderAttachments(
  message: WidgetMessage,
  baseUrl: string,
  escape: (value: string) => string,
): string {
  return (message.attachments ?? [])
    .map((file) => {
      const url = safeAddress(file.data_url, baseUrl);
      const name = fileName(file, url);
      if (!url) return `<span class="file" dir="auto">${escape(name)}</span>`;
      const shown =
        file.file_type === 'image' ? `<img src="${escape(url.href)}" alt="${escape(name)}" loading="lazy" />` : escape(name);
      return `<a class="file" dir="auto" data-testid="omni-widget-file" data-file="${escape(`${message.id}-${file.id}`)}" href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">${shown}</a>`;
    })
    .join('');
}

/** https only; a development server may use http for its own files. */
function safeAddress(address: string | null | undefined, baseUrl: string): URL | null {
  if (!address) return null;
  try {
    const base = new URL(baseUrl, window.location.href);
    const url = new URL(address, base);
    return url.protocol === 'https:' || url.origin === base.origin ? url : null;
  } catch {
    return null;
  }
}

/** The cable sends no file name: there it is the last part of the address. */
function fileName(file: WidgetAttachment, url: URL | null): string {
  const given = file.file_name || file.fallback_title;
  if (given || !url) return given ?? '';
  const last = url.pathname.split('/').pop() ?? '';
  try {
    return decodeURIComponent(last) || url.hostname;
  } catch {
    return last;
  }
}
