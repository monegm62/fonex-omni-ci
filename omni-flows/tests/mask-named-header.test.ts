import { describe, expect, it } from 'vitest';
import { mask } from '../src/observe/mask.js';
import { MASK } from '../src/flows/transfer.js';

describe('a header written as { name, value }', () => {
  it('hides the value of a secret one only', () => {
    expect(mask([{ name: 'Authorization', value: 'Basic dXNlcjpwYXNz' }, { name: 'Accept', value: 'json' }])).toEqual([
      { name: 'Authorization', value: MASK },
      { name: 'Accept', value: 'json' },
    ]);
  });
});

describe('the names omni-ai hides', () => {
  it('are hidden here too, and a queue number is not', () => {
    const shown = { queue_token: 'A18', queueToken: 'A19', next_page_token: 'p', max_tokens: 5 };
    const hidden = [
      'userPassword', 'sessionToken', 'userToken', 'accessToken', 'idToken', 'session_token', 'id_token', 'api_token',
      'csrf_token', 'client_token', 'x-csrf-token', 'token', 'params.token', 'apiKey', 'userAPIKey',
      'oAuthToken', 'stripe_api_key',
    ];
    expect(mask(shown)).toEqual(shown);
    expect(mask(Object.fromEntries(hidden.map((n) => [n, 'v'])))).toEqual(Object.fromEntries(hidden.map((n) => [n, MASK])));
  });
});
