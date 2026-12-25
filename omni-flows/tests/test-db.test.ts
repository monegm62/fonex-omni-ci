import { describe, expect, it } from 'vitest';
import { assertTestDatabase } from './helpers/test-db.js';

describe('live test guard', () => {
  it('accepts only a database named for testing, whatever the host or password says', () => {
    for (const name of ['omni_flows_test', 'test', 'test_omni']) {
      expect(() => assertTestDatabase(`postgres://u:p@h:5432/${name}`)).not.toThrow();
    }
    for (const url of [
      'postgres://u:p@h/omni',
      'postgres://test:test@test-host/omni_flows',
      'postgres://u:p@h/latest',
      'postgres://u:p@h/omni_contest',
    ]) {
      expect(() => assertTestDatabase(url)).toThrow('Refusing');
    }
  });
});
