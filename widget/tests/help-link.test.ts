import { describe, expect, it } from 'vitest';
import { helpCenterUrl } from '../src/shadow-widget';

describe('help centre link', () => {
  it('is an address on the server of the widget, in the chat language', () => {
    expect(helpCenterUrl('https://support.example.com', '/help/acme', 'ar')).toBe('https://support.example.com/help/acme?lang=ar');
  });

  it('is nothing while the help centre is off', () => {
    expect(helpCenterUrl('https://support.example.com', null, 'en')).toBeNull();
  });
});
