/**
 * The formatted text of a ticket's description. The server cleans it when it is saved (Omni::Ticket); this
 * cleans it again before it is drawn, so an old or foreign text can never run anything here, and gives it the
 * one form the server and the public API read well: every line in a paragraph or a list item.
 */
const KEPT = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'UL', 'OL', 'LI', 'A', 'CODE', 'PRE', 'BLOCKQUOTE', 'SPAN', 'IMG']);
const LINES = new Set(['DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'SECTION', 'ARTICLE']);
const DROPPED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'TITLE', 'SVG', 'MATH', 'TEXTAREA', 'SELECT']);
const BOXES = 'div,p,ul,ol,pre,blockquote,h1,h2,h3,h4,h5,h6,table,section,article';
const BLOCKS = new Set(['P', 'UL', 'OL', 'PRE', 'BLOCKQUOTE']);
const LINK = /^(https?:|mailto:|tel:)/i;
/** The rule of the server (Omni::Ticket). Only pictures that were uploaded here: another address would tell its owner who reads the ticket. */
const PICTURE = /^\/rails\/active_storage\/blobs\/(?:redirect\/|proxy\/)?[\w=-]+\/(?!.*\.\.)[^/\s?#]+$/;

function cleanAttributes(from: Element, to: HTMLElement): boolean {
  if (from.tagName === 'A') {
    const href = from.getAttribute('href')?.trim() ?? '';
    if (LINK.test(href)) {
      to.setAttribute('href', href);
      to.setAttribute('target', '_blank');
      to.setAttribute('rel', 'noopener noreferrer');
    }
  }
  if (from.tagName === 'IMG') {
    const src = from.getAttribute('src') ?? '';
    if (!PICTURE.test(src)) return false;
    to.setAttribute('src', src);
    to.setAttribute('alt', from.getAttribute('alt') ?? '');
  }
  return true;
}

function copy(from: Node, to: HTMLElement, doc: Document, inPre = false): void {
  for (const node of Array.from(from.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      // The old form kept the line ends of a plain field.
      const lines = inPre || !text.trim() ? [text] : text.split('\n');
      lines.forEach((line, index) => {
        if (index > 0) to.append(doc.createElement('br'));
        if (line) to.append(doc.createTextNode(line));
      });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const tag = element.tagName.toUpperCase();
      if (DROPPED.has(tag)) continue;
      if (!KEPT.has(tag) && !LINES.has(tag)) {
        copy(element, to, doc, inPre);
        continue;
      }
      // A box around other boxes is no line of its own; the marks keep what stands beside it apart.
      if (LINES.has(tag) && element.querySelector(BOXES)) {
        to.append(doc.createComment(''));
        copy(element, to, doc, inPre);
        to.append(doc.createComment(''));
        continue;
      }
      const made = doc.createElement(LINES.has(tag) ? 'p' : tag.toLowerCase());
      if (!cleanAttributes(element, made)) continue;
      copy(element, made, doc, inPre || tag === 'PRE');
      to.append(made);
    }
  }
}

export function cleanDescription(html: string): string {
  // A document of its own that is only read: nothing in it loads or runs.
  const source = document.implementation.createHTMLDocument('');
  source.body.innerHTML = html;
  const copied = source.createElement('div');
  copy(source.body, copied, source);

  const result = source.createElement('div');
  let line: HTMLElement | null = null;
  for (const node of Array.from(copied.childNodes)) {
    if (node.nodeType === Node.COMMENT_NODE) {
      line = null;
    } else if (BLOCKS.has((node as Element).tagName ?? '')) {
      line = null;
      result.append(node);
    } else if (line || node.textContent?.trim() || (node as Element).tagName === 'IMG') {
      if (!line) result.append((line = source.createElement('p')));
      line.append(node);
    }
  }
  // Marks inside a list item have done their work.
  const marks = source.createNodeIterator(result, NodeFilter.SHOW_COMMENT);
  for (let mark = marks.nextNode(); mark; mark = marks.nextNode()) mark.parentNode?.removeChild(mark);
  return result.textContent?.trim() || result.querySelector('img') ? result.innerHTML : '';
}
