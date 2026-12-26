import { describe, expect, it } from 'vitest';
import { ApiError } from '@/app/api';
import {
  bodySegments, consentPayload, errorKey, headerKind, limitState, sampleCsv, staticFields, uploadErrorKey,
} from '@/modules/campaigns/campaignFormat';

const template = (extra: Record<string, unknown> = {}) => ({
  name: 'promo', language: 'en_US', category: 'MARKETING', status: 'APPROVED', components: [],
  body_text: 'Hi {{1}}, save {{2}}%', variable_count: 2, parameter_format: 'positional' as const,
  header: null, body_variables: ['1', '2'], buttons: [], ...extra,
});
const limit = (tier: string | null, count: number | null, sent: number) => ({
  tier, unique_contacts_per_24h: count, template_sent_24h: sent, quality_rating: null, checked_at: null,
});

describe('campaign format', () => {
  it('tells a known limit, no cap and an unknown limit apart', () => {
    expect(limitState(limit('TIER_2K', 2000, 500))).toEqual({ kind: 'count', limit: 2000, left: 1500 });
    expect(limitState(limit('TIER_250', 250, 900))).toEqual({ kind: 'count', limit: 250, left: 0 });
    expect(limitState(limit('TIER_UNLIMITED', null, 3))).toEqual({ kind: 'none' });
    expect(limitState(limit(null, null, 3))).toEqual({ kind: 'unknown' });
  });

  it('fills positional placeholders by their number', () => {
    const segments = bodySegments(template({ body_text: '{{2}} then {{1}}', body_variables: ['2', '1'] }), ['one', 'two']);
    expect(segments.map((s) => s.text).join('')).toBe('two then one');
    expect(segments.filter((s) => s.variable)).toHaveLength(2);
  });

  it('fills named placeholders by their order in the body, and keeps unfilled ones as written', () => {
    const named = template({
      parameter_format: 'named', body_text: 'Hi {{first_name}}, code {{code}}', body_variables: ['first_name', 'code'],
    });
    expect(bodySegments(named, ['Nadia']).map((s) => s.text).join('')).toBe('Hi Nadia, code {{code}}');
  });

  it('orders the sample columns by placeholder number, the order the server sends them in', () => {
    const swapped = template({ body_text: '{{2}} for {{1}}', body_variables: ['2', '1'] });
    expect(sampleCsv(swapped).split('\n')[0]).toBe('phone,value_1,value_2');
  });

  it('asks for the values the send needs', () => {
    expect(staticFields(template()).fields).toEqual([]);
    const rich = staticFields(template({
      header: { format: 'IMAGE', has_variable: false },
      buttons: [{ type: 'QUICK_REPLY', url_has_variable: false, text: 'Stop' }, { type: 'URL', url_has_variable: true, text: 'Shop' }],
    }));
    expect(rich.fields.map((f) => f.key)).toEqual(['header_media_url', 'button_url_param']);
    expect(rich.buttonIndex).toBe(1);
    expect(rich.supported).toBe(true);
  });

  it('checks the header text and the media link', () => {
    const [text] = staticFields(template({ header: { format: 'TEXT', has_variable: true } })).fields;
    expect(text.problem('')).toBe('required');
    expect(text.problem('a\nb')).toBe('textInvalid');
    expect(text.problem('x'.repeat(61))).toBe('textInvalid');
    expect(text.problem('Sale')).toBeNull();
    const [media] = staticFields(template({ header: { format: 'VIDEO', has_variable: false } })).fields;
    expect(media.problem('http://acme.test/a.mp4')).toBe('linkInvalid');
    expect(media.problem('https://acme.test/a.mp4')).toBeNull();
  });

  it('refuses what one send cannot carry', () => {
    const url = { type: 'URL', url_has_variable: true, text: 'x' };
    expect(staticFields(template({ buttons: [url, url] })).supported).toBe(false);
    expect(staticFields(template({ header: { format: 'LOCATION', has_variable: false } })).supported).toBe(false);
    expect(headerKind(template({ header: { format: 'LOCATION' } }))).toBe('LOCATION');
    expect(staticFields(template({ buttons: [{ type: 'COPY_CODE', url_has_variable: false, text: '' }] })).supported).toBe(false);
    expect(staticFields(template({ components: [{ type: 'CAROUSEL' }] })).supported).toBe(false);
  });

  it('sends consent only when it was ticked', () => {
    expect(consentPayload({ agreed: false, source: 'Shop form', date: '', evidence: '' })).toBeNull();
    expect(consentPayload({ agreed: true, source: ' Shop form ', date: '', evidence: '' })).toEqual({ source: 'Shop form' });
    expect(consentPayload({ agreed: true, source: 'Shop', date: '2026-01-05', evidence: 'F-1' })).toMatchObject({
      source: 'Shop', evidence_ref: 'F-1', given_at: new Date('2026-01-05T00:00:00').toISOString(),
    });
  });

  it('builds a sample with a fake number and a safe column per placeholder', () => {
    const [header, row] = sampleCsv(template()).split('\n');
    expect(header).toBe('phone,value_1,value_2');
    expect(row.startsWith('+201200000000,')).toBe(true);
  });

  it('never passes a server text through', () => {
    const coded = (code: string) => errorKey(new ApiError(422, 'server words', { code }));
    expect(coded('channel_disconnected')).toBe('campaigns.error.channel');
    expect(coded('account_restricted')).toBe('campaigns.error.restricted');
    expect(coded('not_paused')).toBe('campaigns.error.changed');
    expect(coded('something_new')).toBeNull();
    expect(errorKey(new ApiError(429, 'x'))).toBe('campaigns.error.busy');
    expect(errorKey(new ApiError(500, 'PG::Error'))).toBeNull();
    expect(uploadErrorKey(new ApiError(422, 'm', { error: 'file_too_large' }))).toBe('campaigns.uploadError.file_too_large');
    expect(uploadErrorKey(new ApiError(422, 'm', { error: 'something_new' }))).toBe('campaigns.uploadError.generic');
  });
});
