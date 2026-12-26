import { ApiError } from '@/app/api';
import { licenceErrorKey } from '@/app/licenceErrors';
import type { CampaignConsent, ChannelRestriction, MessagingLimit, WhatsappTemplateItem } from '@/app/api';

export const templateKey = (tpl: WhatsappTemplateItem) => `${tpl.name}|${tpl.language}`;

export type LimitState = { kind: 'count'; limit: number; left: number } | { kind: 'none' } | { kind: 'unknown' };

export function limitState(limit: MessagingLimit): LimitState {
  const count = limit.unique_contacts_per_24h;
  if (count !== null) return { kind: 'count', limit: count, left: Math.max(0, count - limit.template_sent_24h) };
  return { kind: limit.tier === 'TIER_UNLIMITED' ? 'none' : 'unknown' };
}

export interface Segment {
  text: string;
  variable?: boolean;
}

/** The body cut at its placeholders: positional ones take column n, named ones their place in the body. */
export function bodySegments(tpl: WhatsappTemplateItem, values: string[]): Segment[] {
  const names = tpl.body_variables ?? [];
  return tpl.body_text
    .split(/(\{\{\s*[^}\s]+\s*\}\})/)
    .filter(Boolean)
    .map((part) => {
      const name = /^\{\{\s*([^}\s]+)\s*\}\}$/.exec(part)?.[1];
      if (name === undefined) return { text: part };
      const index = tpl.parameter_format === 'named' ? names.indexOf(name) : Number(name) - 1;
      return { text: values[index] || part, variable: true };
    });
}

export function headerKind(tpl: WhatsappTemplateItem): string | null {
  return tpl.header?.format ?? null;
}

/** The server sends no more than the template has, so only too few columns is a problem. */
export const tooFewColumns = (tpl: WhatsappTemplateItem, columns: string[]) =>
  columns.length - 1 < (tpl.body_variables?.length ?? 0);

/** A utility restriction does not hold a marketing template. */
export const restrictionFor = (restriction: ChannelRestriction | null, category: string | undefined) =>
  restriction?.reason === 'utility_restricted' && category !== 'UTILITY' ? null : restriction;

export type FieldProblem = 'required' | 'textInvalid' | 'linkInvalid' | null;

export interface StaticField {
  key: 'header_text' | 'header_media_url' | 'button_url_param';
  labelKey: string;
  problem: (value: string) => FieldProblem;
}

const MEDIA = ['IMAGE', 'VIDEO', 'DOCUMENT'];
// The server's list: each needs a value a campaign has no field for.
const UNSUPPORTED_BUTTONS = ['COPY_CODE', 'FLOW', 'MPM', 'OTP'];
const UNSUPPORTED_COMPONENTS = ['CAROUSEL', 'LIMITED_TIME_OFFER'];
// Same rule as the server's parameter check, which the create request does not repeat for these.
const BAD_TEXT = /[\r\n\t]| {5,}/;

const required = (value: string): FieldProblem => (value.trim() ? null : 'required');

/** Campaign-wide values the template needs, and whether one send can carry them all. */
export function staticFields(tpl: WhatsappTemplateItem): { fields: StaticField[]; buttonIndex: number; supported: boolean } {
  const fields: StaticField[] = [];
  const header = headerKind(tpl);
  if (header === 'TEXT' && tpl.header?.has_variable) {
    fields.push({
      key: 'header_text',
      labelKey: 'campaigns.field.headerText',
      problem: (v) => required(v) ?? (v.length > 60 || BAD_TEXT.test(v) ? 'textInvalid' : null),
    });
  }
  if (header && MEDIA.includes(header)) {
    fields.push({
      key: 'header_media_url',
      labelKey: `campaigns.field.${header}`,
      problem: (v) => required(v) ?? (/^https:\/\/\S+$/.test(v.trim()) ? null : 'linkInvalid'),
    });
  }
  const dynamic = (tpl.buttons ?? []).flatMap((b, i) => (b.url_has_variable ? [i] : []));
  if (dynamic.length > 0) {
    fields.push({ key: 'button_url_param', labelKey: 'campaigns.field.buttonLink', problem: required });
  }
  const supported =
    dynamic.length <= 1 &&
    (!header || header === 'TEXT' || MEDIA.includes(header)) &&
    !(tpl.buttons ?? []).some((b) => UNSUPPORTED_BUTTONS.includes(b.type)) &&
    !(tpl.components ?? []).some((c) => UNSUPPORTED_COMPONENTS.includes(String(c.type).toUpperCase()));
  return { fields, buttonIndex: dynamic[0] ?? 0, supported };
}

export interface ConsentForm {
  agreed: boolean;
  source: string;
  date: string;
  evidence: string;
}

export const EMPTY_CONSENT: ConsentForm = { agreed: false, source: '', date: '', evidence: '' };

export function consentPayload(form: ConsentForm): CampaignConsent | null {
  const source = form.source.trim();
  if (!form.agreed || !source) return null;
  return {
    source,
    ...(form.date ? { given_at: new Date(`${form.date}T00:00:00`).toISOString() } : {}),
    ...(form.evidence.trim() ? { evidence_ref: form.evidence.trim() } : {}),
  };
}

/** Positional values are sent in column order, so {{1}} comes first wherever it stands in the text. */
export function orderedVariables(tpl: WhatsappTemplateItem | null): string[] {
  const names = tpl?.body_variables ?? [];
  return tpl?.parameter_format === 'named' ? names : [...names].sort((a, b) => Number(a) - Number(b));
}

export function sampleCsv(tpl: WhatsappTemplateItem | null): string {
  const names = orderedVariables(tpl);
  const columns = names.map((n) => (tpl?.parameter_format === 'named' ? n : `value_${n}`));
  return [['phone', ...columns].join(','), ['+201200000000', ...names.map(() => 'Demo')].join(',')].join('\n');
}

const UPLOAD_ERRORS = [
  'only_csv', 'not_plain_csv', 'file_name_too_long', 'file_name_special_chars', 'empty_file', 'too_many_rows',
  'file_too_large', 'missing_phone_column', 'invalid_consent',
];

const errorBody = (error: unknown) =>
  error instanceof ApiError ? (error.body as { code?: string; error?: string } | undefined) : undefined;

export function uploadErrorKey(error: unknown): string {
  const body = errorBody(error);
  const key = body?.code ?? body?.error;
  return `campaigns.uploadError.${key && UPLOAD_ERRORS.includes(key) ? key : 'generic'}`;
}

// The server's stable codes, in our own words; a code without one shows only the heading.
const ERROR_CODES: Record<string, string> = {
  channel_disconnected: 'channel',
  template_not_found: 'template',
  template_not_approved: 'template',
  template_category_not_allowed: 'template',
  quality: 'quality',
  account_restricted: 'restricted',
  utility_restricted: 'restricted',
  spam_limit: 'restricted',
  portfolio_pacing: 'restricted',
  billing: 'billing',
  daily_limit: 'limit',
  upload_expired: 'audience',
  upload_wrong_channel: 'audience',
  // A lost answer to a send that worked looks like this on the next try.
  upload_not_found: 'used',
  upload_too_few_columns: 'columns',
  schedule_invalid: 'schedule',
  template_unsupported: 'unsupported',
  template_param_missing: 'params',
  template_param_invalid: 'params',
  template_param_unexpected: 'params',
  not_paused: 'changed',
  not_cancellable: 'changed',
};

export function errorKey(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 429) return 'campaigns.error.busy';
  const licence = licenceErrorKey(error);
  if (licence) return licence;
  const known = ERROR_CODES[errorBody(error)?.code ?? ''];
  return known ? `campaigns.error.${known}` : null;
}
