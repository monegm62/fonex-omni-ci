// node --test tools/licence-issuer/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './licence.mjs';

const folder = mkdtempSync(join(tmpdir(), 'licence-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const at = (name) => join(folder, name);
const year = new Date().getUTCFullYear() + 1;

const signArgs = (key, out, change = {}) =>
  Object.entries({
    key: at(key), out: at(out), installation: '0f0e0d0c-0b0a-4908-8706-050403020100', customer: 'Demo Customer', plan: 'Standard',
    companies: '3', users: '25', channels: 'unlimited', ends: `${year}-12-31`, ...change,
  }).flatMap(([name, value]) => [`--${name}`, value]);

test('a licence made with a new key is read back with its public key', async () => {
  await run(['keygen', '--name', 'demo-1', '--out', folder, '--no-passphrase']);
  await run(['sign', ...signArgs('demo-1.key', 'a.lic')]);
  const shown = JSON.parse(await run(['show', at('a.lic'), '--pub', at('demo-1.pub')]));
  assert.equal(shown.customer, 'Demo Customer');
  assert.deepEqual([shown.companies, shown.users, shown.channels, shown.grace_days], [3, 25, null, 14]);
  assert.equal(shown.ends_on, `${year}-12-31`);
  assert.match(readFileSync(at('a.lic'), 'utf8'), /^FXL1\.demo-1\.[\w-]+\.[\w-]{86}\n$/);
});

test('a changed licence and another key are refused', async () => {
  await run(['keygen', '--name', 'demo-2', '--out', folder, '--no-passphrase']);
  await run(['sign', ...signArgs('demo-2.key', 'b.lic')]);
  await run(['keygen', '--name', 'demo-3', '--out', folder, '--no-passphrase']);
  await assert.rejects(() => run(['show', at('b.lic'), '--pub', at('demo-3.pub')]), /signature/);
  const [version, key, payload, signature] = readFileSync(at('b.lic'), 'utf8').split('.');
  const more = Buffer.from(Buffer.from(payload, 'base64url').toString().replace('"users":25', '"users":99')).toString('base64url');
  writeFileSync(at('c.lic'), [version, key, more, signature].join('.'));
  await assert.rejects(() => run(['show', at('c.lic'), '--pub', at('demo-2.pub')]), /signature/);
});

test('a passphrase is asked for, twice for a new key, and signing asks again', async () => {
  const asked = [];
  const typing = (...answers) => async (question) => (asked.push(question), answers.shift());
  const make = ['keygen', '--name', 'demo-4', '--out', folder];
  await assert.rejects(() => run(make, typing('')), /--no-passphrase/);
  await assert.rejects(() => run(make, typing('made-up words', 'other words')), /not the same/);
  assert.doesNotMatch(await run(make, typing('made-up words', 'made-up words')), /WARNING|made-up/);
  assert.match(readFileSync(at('demo-4.key'), 'utf8'), /ENCRYPTED/);
  await assert.rejects(() => run(['sign', ...signArgs('demo-4.key', 'd.lic')], typing('wrong')));
  await run(['sign', ...signArgs('demo-4.key', 'd.lic')], typing('made-up words'));
  assert.equal(asked.length, 7);
});

test('a key without a passphrase says so, and without a terminal nothing is made', async () => {
  assert.match(await run(['keygen', '--name', 'demo-8', '--out', folder, '--no-passphrase']), /WARNING.*NOT encrypted/);
  const tool = fileURLToPath(new URL('./licence.mjs', import.meta.url));
  const made = spawnSync(process.execPath, [tool, 'keygen', '--name', 'demo-9', '--out', folder], { input: 'words\nwords\n', encoding: 'utf8' });
  assert.equal(made.status, 1);
  assert.match(made.stderr, /terminal/);
  assert.equal(existsSync(at('demo-9.key')), false);
});

test('the private key never goes into a repository, and no key is overwritten', async () => {
  mkdirSync(at('repo/.git'), { recursive: true });
  mkdirSync(at('repo/keys'));
  await assert.rejects(() => run(['keygen', '--name', 'demo-5', '--out', at('repo/keys')]), /repository/);
  await run(['keygen', '--name', 'demo-6', '--out', folder, '--no-passphrase']);
  await assert.rejects(() => run(['keygen', '--name', 'demo-6', '--out', folder]), /exists already/);
});

test('wrong values are named', async () => {
  await run(['keygen', '--name', 'demo-7', '--out', folder, '--no-passphrase']);
  const refused = (change, message) => assert.rejects(() => run(['sign', ...signArgs('demo-7.key', 'e.lic', change)]), message);
  await refused({ users: '0' }, /--users/);
  await refused({ users: 'many' }, /--users/);
  await refused({ ends: '2020-01-01' }, /past/);
  await refused({ ends: `${year}-02-30` }, /--ends/);
  await refused({ installation: 'my server' }, /--installation/);
  await refused({ customer: ' ' }, /--customer/);
  await assert.rejects(() => run(['help']), /keygen/);
});
