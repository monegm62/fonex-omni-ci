// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { describe, expect, it } from 'vitest';

describe('dev nginx security headers', () => {
  const conf = readFileSync('../dev/nginx/dev.conf', 'utf-8');
  const block = (path: string): string => conf.split(/\n {4}location /).find((b) => b.startsWith(`${path} {`)) ?? '';
  const header = (name: string): string => block('/app/').match(new RegExp(`add_header ${name} "([^"]*)" always;`))?.[1] ?? '';
  const directive = (name: string): string[] =>
    header('Content-Security-Policy').split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name)?.slice(1) ?? [];
  // The one inline script: the React refresh preamble of the Vite dev server (a build has none).
  const preamble = react.preambleCode.replace('__BASE__', '/app/');
  const preambleHash = `'sha256-${createHash('sha256').update(preamble).digest('base64')}'`;

  it('runs only its own scripts, and no inline one but the dev preamble', () => {
    expect(directive('default-src')).toEqual(["'self'"]);
    expect(directive('script-src')).toEqual(["'self'", preambleHash]);
    expect(readFileSync('index.html', 'utf-8')).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  });

  it('cannot be framed, frames nothing and talks only to this host', () => {
    expect(directive('frame-ancestors')).toEqual(["'none'"]);
    expect(directive('frame-src')).toEqual(["'none'"]);
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('connect-src')).toEqual(["'self'", 'ws://$http_host', 'wss://$http_host']);
    expect(header('X-Frame-Options')).toBe('DENY');
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(header('Permissions-Policy')).toContain('camera=()');
  });

  it('leaves the widget embeddable and the sign-in pages as they were', () => {
    for (const path of ['/widget/', '/auth/']) {
      expect(block(path)).not.toBe('');
      expect(block(path)).not.toContain('add_header');
    }
    expect(conf.split(/\n {4}location /)[0]).not.toContain('Content-Security-Policy');
  });
});
