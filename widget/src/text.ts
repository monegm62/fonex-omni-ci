const TRAILING = new Set('.,;:!?،؛؟»])}');

/** The text of a message, where every https address is a link. */
export function renderText(text: string, escape: (value: string) => string): string {
  return text
    .split(/(https:\/\/[^\s<>"']+)/)
    .map((part, i) => {
      if (i % 2 === 0) return escape(part);
      const address = withoutTrailing(part);
      const rest = escape(part.slice(address.length));
      if (!isAddress(address)) return escape(address) + rest;
      return `<a href="${escape(address)}" target="_blank" rel="noopener noreferrer">${escape(address)}</a>${rest}`;
    })
    .join('');
}

/** "(see https://example.com/a)." ends before the bracket; "https://example.com/a_(b)" keeps its own. */
function withoutTrailing(address: string): string {
  let end = address.length;
  while (TRAILING.has(address[end - 1])) {
    const kept = address.slice(0, end);
    if (kept.endsWith(')') && kept.split('(').length >= kept.split(')').length) break;
    end -= 1;
  }
  return address.slice(0, end);
}

function isAddress(address: string): boolean {
  try {
    return new URL(address).protocol === 'https:';
  } catch {
    return false;
  }
}
