import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '@/app/api';
import { i18n } from '@/app/i18n';
import { errorText, serverText } from '@/app/serverCodes';

describe('Codes of the server about Meta', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('gives a code its words in both languages, and leaves any other text as it is', async () => {
    expect(serverText('meta_token_refused', i18n.t)).toBe('Meta refused this access token.');
    expect(serverText('100 - Invalid parameter', i18n.t)).toBe('100 - Invalid parameter');
    expect(serverText(null, i18n.t)).toBe('');
    await i18n.changeLanguage('ar');
    expect(serverText('meta_page_taken', i18n.t)).toBe('هذه الصفحة مربوطة بالفعل في مساحة عمل أخرى.');
  });

  it('names a refused request by its code, else by the message of the server', () => {
    const refused = (error: string) => new ApiError(422, 'server text', { error });
    expect(errorText(refused('meta_wrong_account'), i18n.t)).toBe('This access token is for another Page or account.');
    expect(errorText(refused('meta_app_taken'), i18n.t)).toBe('This Meta app is already connected in another workspace.');
    expect(errorText(refused('unprocessable_entity'), i18n.t)).toBe('server text');
    expect(errorText('odd', i18n.t)).toBe('');
  });
});
