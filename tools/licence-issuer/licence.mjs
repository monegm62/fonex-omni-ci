#!/usr/bin/env node
// Makes the key pair and signs the licences of Fonex Omni installations. Node 20 or later, no packages.
// Runs on the owner's own computer; no server ever needs it. See README.md.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const VERSION = 'FXL1';
const KEY_NAME = /^[a-z0-9-]{1,40}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const USAGE = `node licence.mjs keygen --name <key name> --out <folder outside any repository> [--no-passphrase]
node licence.mjs sign --key <key name>.key --installation <Installation ID> --customer <name> --plan <name>
     --companies <number|unlimited> --users <number|unlimited> --channels <number|unlimited>
     --ends <YYYY-MM-DD> [--grace <days, 14>] --out <file>.lic
node licence.mjs show <file>.lic --pub <key name>.pub
It asks for the passphrase of the private key. --no-passphrase stores the key unencrypted.`;

/** Asks in the terminal without showing what is typed. */
function askHidden(question) {
  if (!process.stdin.isTTY) throw new Error('The passphrase is typed in a terminal window. Start this command there.');
  process.stderr.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((done, stop) => {
    terminal.once('SIGINT', () => stop(new Error('Stopped')));
    terminal.once('line', done);
  }).finally(() => {
    terminal.close();
    process.stderr.write('\n');
  });
}

function need(values, ...names) {
  const missing = names.filter((name) => !values[name]?.trim());
  if (missing.length) throw new Error(`Missing: ${missing.map((name) => `--${name}`).join(', ')}`);
}

function insideRepository(folder) {
  for (let at = resolve(folder); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (at === dirname(at)) return false;
  }
}

async function newPassphrase(ask) {
  const passphrase = await ask('New passphrase for the private key: ');
  if (!passphrase) throw new Error('Type a passphrase, or add --no-passphrase to store the key unencrypted');
  if ((await ask('The same passphrase again: ')) !== passphrase) throw new Error('The two passphrases are not the same');
  return passphrase;
}

async function keygen(values, ask) {
  need(values, 'name', 'out');
  if (!KEY_NAME.test(values.name)) throw new Error('--name: small letters, digits and "-", at most 40');
  if (insideRepository(values.out)) throw new Error('--out is inside a git repository. Keep the private key outside.');
  const file = join(values.out, values.name);
  if (existsSync(`${file}.key`) || existsSync(`${file}.pub`)) throw new Error('A key of this name exists already. It is not overwritten.');
  const open = values['no-passphrase'];
  const secret = { type: 'pkcs8', format: 'pem', ...(!open && { cipher: 'aes-256-cbc', passphrase: await newPassphrase(ask) }) };
  const pair = generateKeyPairSync('ed25519');
  writeFileSync(`${file}.key`, pair.privateKey.export(secret), { flag: 'wx', mode: 0o600 });
  writeFileSync(`${file}.pub`, pair.publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
  const warning = open ? 'WARNING: the private key is NOT encrypted. Whoever copies the file can make licences.\n' : '';
  return `${warning}Private key: ${file}.key (keep it secret, and keep a copy)\nPublic key:  ${file}.pub (goes into the release)`;
}

function whole(name, value, least) {
  if (!/^\d{1,8}$/.test(value) || Number(value) < least) throw new Error(`--${name}: a whole number, ${least} or more`);
  return Number(value);
}

const limit = (name, value) => (value === 'unlimited' ? null : whole(name, value, 1));

function lastDay(value) {
  const day = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value)
    throw new Error('--ends: a date like 2027-12-31');
  if (day.getTime() + 86_400_000 < Date.now()) throw new Error('--ends is in the past');
  return value;
}

async function signLicence(values, ask) {
  need(values, 'key', 'installation', 'customer', 'plan', 'companies', 'users', 'channels', 'ends', 'out');
  const installation = values.installation.trim().toLowerCase();
  if (!UUID.test(installation)) throw new Error('--installation: copy the Installation ID from the Workspaces page');
  const keyName = basename(values.key).replace(/\.key$/, '');
  if (!KEY_NAME.test(keyName)) throw new Error('--key: the file must keep its name, <key name>.key');
  const payload = {
    licence_id: randomUUID(),
    installation_id: installation,
    customer: values.customer.trim(),
    plan_name: values.plan.trim(),
    companies: limit('companies', values.companies),
    users: limit('users', values.users),
    channels: limit('channels', values.channels),
    ends_on: lastDay(values.ends),
    grace_days: whole('grace', values.grace ?? '14', 0),
    issued_at: new Date().toISOString(),
  };
  const data = `${VERSION}.${keyName}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  const pem = readFileSync(values.key, 'utf8');
  const key = createPrivateKey({ key: pem, ...(pem.includes('ENCRYPTED') && { passphrase: await ask('Passphrase of the private key: ') }) });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('--key is not an Ed25519 key');
  const text = `${data}.${sign(null, Buffer.from(data), key).toString('base64url')}\n`;
  writeFileSync(values.out, text, { flag: 'wx' });
  return `Licence: ${values.out}\n${JSON.stringify(payload, null, 2)}`;
}

function show(values, file) {
  need(values, 'pub');
  if (!file) throw new Error('Name the licence file');
  const text = readFileSync(file, 'utf8').trim();
  const at = text.lastIndexOf('.');
  const ok = verify(null, Buffer.from(text.slice(0, at)), createPublicKey(readFileSync(values.pub)), Buffer.from(text.slice(at + 1), 'base64url'));
  if (!ok) throw new Error('The signature is not from this key');
  return JSON.stringify(JSON.parse(Buffer.from(text.split('.')[2], 'base64url').toString()), null, 2);
}

export async function run(argv, ask = askHidden) {
  const [command, ...args] = argv;
  const names = ['name', 'out', 'key', 'installation', 'customer', 'plan', 'companies', 'users', 'channels', 'ends', 'grace', 'pub'];
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...Object.fromEntries(names.map((name) => [name, { type: 'string' }])), 'no-passphrase': { type: 'boolean' } },
  });
  if (command === 'keygen') return keygen(values, ask);
  if (command === 'sign') return signLicence(values, ask);
  if (command === 'show') return show(values, positionals[0]);
  throw new Error(USAGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(await run(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
