/** User Input and every button, list and card step: send, wait, match, retry. */
import { list, type Settings } from '../flows/catalogue.js';
import { lookup } from './expressions.js';
import { requestHandover } from './handover.js';
import { asksForPerson } from './human-request.js';
import { matchOption, matchPhrase, safeRegex, type OfferedOption } from './match.js';
import type { Outcome, StepContext } from './step-context.js';
import type { Button, Card, Channel, InboundMessage, Item } from './types.js';
import { assignParam, cut } from './values.js';

const MAX_ANSWER = 4_096;
const INTENT_PHRASE_CONFIDENCE = 100;

/** How many buttons a channel's element takes; omni-core numbers them as text elsewhere. */
const MAX_OPTIONS: Record<string, number> = {
  quick_replies: 13,
  dynamic_quick_reply: 13,
  interactive_list: 10,
  dynamic_interactive_list: 10,
  interactive_button: 3,
  carousel: 10,
  dynamic_carousel: 10,
};

export const MESSAGE_LIMITS: Record<Channel, number> = {
  web_chat: 4_000,
  facebook: 2_000,
  instagram: 1_000,
  whatsapp: 4_096,
};
/** WhatsApp takes a shorter body above buttons and lists. */
const WHATSAPP_INTERACTIVE_LIMIT = 1_024;
export const messageLimit = (ctx: StepContext) =>
  ctx.run.context.context.channel ? MESSAGE_LIMITS[ctx.run.context.context.channel] : 4_000;
const bodyLimit = (ctx: StepContext) =>
  ctx.run.context.context.channel === 'whatsapp' ? WHATSAPP_INTERACTIVE_LIMIT : messageLimit(ctx);

type Extra = Record<string, unknown>;

const pairs = (ctx: StepContext, entries: unknown, extra?: Extra): Record<string, string> =>
  Object.fromEntries(
    list(entries)
      .map((e) => [ctx.text(e.key, extra), ctx.text(e.value, extra)])
      .filter(([key]) => key),
  );

function button(
  ctx: StepContext,
  option: Settings,
  payload: string,
  port: string,
  max: { title: number; description?: number },
  extra?: Extra,
): { button: Button; offered: OfferedOption } {
  const title = cut(ctx.text(option.title, extra), max.title).trim();
  return {
    button: { title, description: cut(ctx.text(option.description, extra), max.description ?? 1_000), payload },
    offered: { payload, title, port, params: pairs(ctx, option.payload, extra) },
  };
}

/** The array a dynamic step reads, from `params.x` or `config.x`, braces or not. */
function itemsAt(ctx: StepContext): unknown[] {
  const path = String(ctx.settings.path ?? '').replace(/[{}\s]/g, '');
  const items = lookup(ctx.scope, path);
  return Array.isArray(items) ? items.slice(0, MAX_OPTIONS[ctx.step.type]) : [];
}

interface Offer {
  item: Item;
  offered: OfferedOption[];
}

/** A web address as omni-core can read it (non-ASCII encoded), or nothing. */
function webUrl(value: string): string {
  if (!/^https?:\/\/[^/\s]/i.test(value.trim())) return '';
  try {
    const url = new URL(value.trim());
    // What Ruby's URI (omni-core) refuses and URL leaves: brackets after the host, a second '#'.
    const brackets = (part: string) => part.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
    url.pathname = brackets(url.pathname);
    if (url.hash) url.hash = `#${brackets(url.hash.slice(1)).replace(/#/g, '%23')}`;
    return url.href
      .replace(/%(?![0-9A-Fa-f]{2})/g, '%25')
      .replace(/[|{}^`\\"<> ]/g, (c) => encodeURIComponent(c));
  } catch {
    return '';
  }
}

/** Cards, static or dynamic; a URL button is sent but answers nothing. */
function cards(ctx: StepContext, source: Array<{ card: Settings; buttons: Settings[]; extra?: Extra }>): Offer {
  const offered: OfferedOption[] = [];
  const out: Card[] = source.map(({ card, buttons, extra }, index) => ({
    title: cut(ctx.text(card.title, extra), 80),
    subtitle: cut(ctx.text(card.subtitle, extra), 80),
    media_url: webUrl(ctx.text(card.media_url, extra)),
    buttons: buttons.slice(0, 3).flatMap((b) => {
      const dynamic = extra !== undefined;
      const id = dynamic ? `${index}:${String(b.id ?? '')}` : String(b.id);
      const port = dynamic ? 'out' : `option:${String(b.id)}`;
      const made = button(ctx, b, `o:${ctx.step.id}:${id}`, port, { title: 20 }, extra);
      // omni-core refuses a batch with a nameless button or an address it cannot open.
      if (!made.button.title) return [];
      if (b.kind === 'url') {
        const url = webUrl(ctx.text(b.url, extra));
        return url ? [{ ...made.button, url }] : [];
      }
      if (dynamic) Object.assign(made.offered.params, pairs(ctx, ctx.settings.item_keys, extra));
      offered.push(made.offered);
      return [made.button];
    }),
  }));
  return { item: { kind: 'cards', cards: out }, offered };
}

/** What a step shows, or null when a dynamic one has nothing to show. */
function offer(ctx: StepContext): Offer | null {
  const s = ctx.settings;
  const type = ctx.step.type;
  const id = (suffix: unknown) => `o:${ctx.step.id}:${String(suffix)}`;
  const statics = (options: unknown, max: { title: number; description?: number }) =>
    list(options)
      .slice(0, MAX_OPTIONS[type])
      .map((o) => button(ctx, o, id(o.id), `option:${String(o.id)}`, max))
      .filter((m) => m.button.title);
  const split = (made: ReturnType<typeof statics>) => ({
    buttons: made.map((m) => m.button),
    offered: made.map((m) => m.offered),
  });
  const message = () => cut(ctx.text(s.message), bodyLimit(ctx));
  const frame = () => ({ body: cut(ctx.text(s.body), bodyLimit(ctx)), footer: cut(ctx.text(s.footer), 60) });

  if (type === 'quick_replies') {
    const { buttons, offered } = split(statics(s.buttons, { title: 20 }));
    return { item: { kind: 'quick_replies', text: message(), buttons }, offered };
  }
  if (type === 'interactive_list') {
    const { buttons, offered } = split(statics(s.rows, { title: 24, description: 72 }));
    const header = cut(ctx.text(s.header), 60);
    const action_title = cut(ctx.text(s.action_title), 20);
    return { item: { kind: 'list', header, ...frame(), action_title, rows: buttons }, offered };
  }
  if (type === 'interactive_button') {
    const { buttons, offered } = split(statics(s.buttons, { title: 20 }));
    const kind = String(s.header_type ?? '');
    const link = ctx.text(s.header_link);
    const header = !kind || !link ? null : kind === 'text' ? { type: kind, text: cut(link, 60) } : { type: kind, link };
    return { item: { kind: 'buttons', header, ...frame(), buttons }, offered };
  }
  if (type === 'carousel') {
    const source = list(s.cards).slice(0, MAX_OPTIONS[type]);
    return cards(ctx, source.map((card) => ({ card, buttons: list(card.buttons) })));
  }

  const items = itemsAt(ctx);
  if (items.length === 0) return null;
  if (type === 'dynamic_carousel') {
    return cards(ctx, items.map((item) => ({ card: s, buttons: list(s.buttons), extra: { item } })));
  }
  const template = (s.button ?? {}) as Settings;
  const made = items.map((item, index) => {
    const extra = { item };
    const one = button(ctx, template, id(index), 'out', { title: type === 'dynamic_quick_reply' ? 20 : 24, description: 72 }, extra);
    Object.assign(one.offered.params, pairs(ctx, s.item_keys, extra));
    return one;
  });
  const { buttons, offered } = split(made.filter((m) => m.button.title));
  if (buttons.length === 0) return null;
  if (type === 'dynamic_quick_reply') return { item: { kind: 'quick_replies', text: message(), buttons }, offered };
  const header = cut(ctx.text(s.header), 60);
  const action_title = cut(ctx.text(s.action_title), 20);
  return { item: { kind: 'list', header, ...frame(), action_title, rows: buttons }, offered };
}

const say = (item: Item) => [{ delay: 0, item }];
const wait = { kind: 'wait', for: 'customer' } as const;

/** One more wrong answer: the message again, or the failure path once the retries are used up. */
function retry(ctx: StepContext, failureText: string): Outcome {
  const tries = (ctx.run.state.tries ?? 0) + 1;
  ctx.run.state.tries = tries;
  if (tries > Number(ctx.settings.retry_count ?? 0)) {
    if (ctx.graph.next(ctx.step.id, 'failure')) return { next: { kind: 'port', port: 'failure' }, log: { failed: true } };
    const message = 'The customer gave no valid answer';
    return { next: { kind: 'end', status: 'failed', errorType: 'STEP_EXECUTION_ERROR', message } };
  }
  const text = cut(ctx.text(failureText), messageLimit(ctx));
  return { send: text ? say({ kind: 'text', text }) : [], next: wait };
}

/** The customer wants a person, not this question: the flow steps aside. */
async function toPerson(ctx: StepContext): Promise<Outcome> {
  await requestHandover(ctx, ctx.ordinal, 'The customer asked for a person');
  return { next: { kind: 'end', status: 'handed_over' }, log: { asked_for_person: true } };
}

export async function userInput(ctx: StepContext, input?: InboundMessage): Promise<Outcome> {
  const s = ctx.settings;
  if (!input) {
    ctx.run.state.tries = 0;
    const text = cut(ctx.text(s.question), messageLimit(ctx));
    return { send: say({ kind: 'text', text }), next: wait };
  }
  if (asksForPerson(input.text)) return toPerson(ctx);
  const answer = cut(input.text.trim() || input.attachments[0]?.url || '', MAX_ANSWER);
  const pattern = ctx.text(s.regex);
  let valid = answer !== '';
  if (pattern) {
    const regex = safeRegex(pattern);
    if (!regex) return ctx.fail('The pattern of the question cannot be run', 'FLOW_FORMAT_ERROR');
    valid = valid && regex.test(answer);
  }
  if (!valid) return retry(ctx, String(s.error_message ?? ''));
  const parameter = ctx.text(s.parameter);
  if (parameter) assignParam(ctx.run.context.params, parameter, answer);
  return { next: { kind: 'port', port: 'out' } };
}

/** An Intent List phrase that names an INTENT flow lets the customer jump there (design 9). */
async function intentJump(ctx: StepContext, text: string): Promise<Outcome | null> {
  const phrases = list(ctx.settings.intents).map((m) => ctx.text(m.text)).filter(Boolean);
  if (phrases.length === 0 || !text.trim()) return null;
  const { store, intent } = ctx.deps;
  const triggers = await store.triggers(ctx.run.accountId, 'INTENT');
  if (triggers.length === 0) return null;
  const labels = [...new Set([...phrases, ...triggers.map((t) => t.value)])];
  const phrase = matchPhrase(text, labels);
  const found = intent
    ? await intent.detect(ctx.run.accountId, text, labels)
    : phrase
      ? { label: phrase, confidence: INTENT_PHRASE_CONFIDENCE }
      : null;
  if (!found) return null;
  const { intentConfidenceThreshold } = await store.settings(ctx.run.accountId);
  if (found.confidence < intentConfidenceThreshold) return null;
  const target = ctx.rank(triggers.filter((t) => t.value === found.label))[0];
  if (!target) return null;
  return {
    spawn: [{ candidate: target, key: 'INTENT', value: found.label, child: false }],
    next: { kind: 'end', status: 'cancelled', message: 'The customer moved to another flow' },
    log: { intent: found.label },
  };
}

export async function choice(ctx: StepContext, input?: InboundMessage): Promise<Outcome> {
  if (!input) {
    const shown = offer(ctx);
    if (!shown || (shown.item.kind !== 'cards' && shown.offered.length === 0)) {
      // With nowhere to go, the run fails so that the AI Agent or a person gets the customer.
      if (ctx.graph.next(ctx.step.id, 'failure')) return { next: { kind: 'port', port: 'failure' }, log: { items: 0 } };
      return ctx.fail('The menu has nothing to show');
    }
    ctx.run.state.offered = shown.offered;
    ctx.run.state.tries = 0;
    return { send: say(shown.item), next: wait };
  }
  let chosen = matchOption(input, ctx.run.state.offered ?? []);
  // B1-B3: a menu read from data answers with the entry as it is now, and not at all once it is off.
  if (chosen && (ctx.step.type === 'dynamic_quick_reply' || ctx.step.type === 'dynamic_interactive_list')) {
    const { title, payload } = chosen;
    const now = (offer(ctx)?.offered ?? []).filter((o) => o.title === title);
    chosen = now.find((o) => o.payload === payload) ?? now[0];
  }
  if (chosen) {
    for (const [key, value] of Object.entries(chosen.params)) assignParam(ctx.run.context.params, key, value);
    return { next: { kind: 'port', port: chosen.port }, log: { chosen: chosen.title } };
  }
  const jump = await intentJump(ctx, input.text);
  if (jump) return jump;
  if (asksForPerson(input.text)) return toPerson(ctx);
  const messages = list(ctx.settings.failure_messages);
  const message = messages[Math.min(ctx.run.state.tries ?? 0, messages.length - 1)];
  return retry(ctx, String(message?.text ?? ''));
}
