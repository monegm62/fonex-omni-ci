import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The server takes a file of 20 MB; nginx alone would refuse it above 1 MB.
describe('dev nginx upload limit', () => {
  const conf = readFileSync('../dev/nginx/dev.conf', 'utf-8');
  const blocks = conf.split(/\n {4}location /).slice(1);
  const big = blocks.filter((b) => b.includes('client_max_body_size 21m') && b.includes('audience-uploads'));

  it('allows 21 MB on the audience upload path', () => {
    expect(big).toHaveLength(1);
    const pattern = new RegExp(big[0].split(' ')[1]);
    expect(pattern.test('/api/omni/v1/campaigns/audience-uploads')).toBe(true);
    expect(pattern.test('/api/omni/v1/campaigns')).toBe(false);
    expect(pattern.test('/api/omni/v1/campaigns/audience-uploads-old')).toBe(false);
    expect(pattern.test('/api/omni/v1/campaigns/audience-uploads/1')).toBe(false);
    expect(big[0]).toContain('proxy_pass http://omni-core:3000;');
  });
});
