import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '@/app/i18n';
import { DEFAULT_BRANDING, readableOn } from '@/design-system/branding';
import { lampLevel, WaitingLamp } from '@/modules/inbox/WaitingLamp';
import { shortAge } from '@/modules/inbox/relativeTime';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

describe('waiting lamp', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    await i18n.changeLanguage('en');
  });

  it('rises with the wait, always shows a little, and stops at full', () => {
    expect(lampLevel(ago(0), NOW)).toBe(10);
    expect(lampLevel(ago(5), NOW)).toBe(50);
    expect(lampLevel(ago(600), NOW)).toBe(100);
    expect(lampLevel('not a date', NOW)).toBe(0);
  });

  it('says how long in words, and keeps counting on an open screen', () => {
    render(<WaitingLamp since={ago(6)} />);
    expect(screen.getByTestId('waiting-lamp')).toHaveAttribute('title', 'Waiting since 6m');
    act(() => void vi.advanceTimersByTime(2 * 60_000));
    expect(screen.getByTestId('waiting-lamp')).toHaveAttribute('title', 'Waiting since 8m');
  });

  it('uses the approved Arabic words', async () => {
    await i18n.changeLanguage('ar');
    render(<WaitingLamp since={ago(0)} />);
    expect(screen.getByTestId('waiting-lamp').title).toMatch(/^في انتظار الرد منذ 1\s?د$/);
  });
});

describe('short age', () => {
  it('goes from minutes to hours to days', () => {
    expect(shortAge(ago(0), 'en', NOW)).toBe('');
    expect(shortAge(ago(59), 'en', NOW)).toBe('59m');
    expect(shortAge(ago(61), 'en', NOW)).toBe('1h');
    expect(shortAge(ago(60 * 49), 'en', NOW)).toBe('2d');
  });
});

describe('text on a colour a workspace chose', () => {
  it('is dark on the yellow lamp and white on a dark accent', () => {
    expect(readableOn(DEFAULT_BRANDING.accent_color)).toBe(DEFAULT_BRANDING.primary_dark_color);
    expect(readableOn('#0C646E')).toBe('#FFFFFF');
  });
});
