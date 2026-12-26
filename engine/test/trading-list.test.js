import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openD1 } from '../../server/d1.mjs';
import { addressList, approved, holds, multicallEach, MM } from '../worker/sources.js';
import { ipKey, forgetIps, network } from '../worker/ip.js';
import { byContract, checksOf } from '../../server/market.mjs';

const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), C = '0x' + 'c3'.repeat(20);
const word = (h) => h.replace('0x', '').padStart(64, '0');
const abi = (...l) => '0x' + word('20') + word(l.length.toString(16)) + l.map(word).join('');
const open = () => openD1(':memory:', fileURLToPath(new URL('../migrations', import.meta.url)));
const add = (db, key, address) => db.prepare("INSERT INTO tokens (key, symbol, name, address, decimals, kind) VALUES (?, ?, ?, ?, 18, 'token')").bind(key, key.split(':')[1].toUpperCase(), key, address).run();

test('addressList reads an ABI address[] and refuses anything else', () => {
  assert.deepEqual(addressList(abi(A, B)), [A, B]);
  for (const bad of [null, '0x', '0x' + word('20'), abi(), abi(A, B).slice(0, -64), '0x' + word('40') + word('1') + word(A)]) assert.throws(() => addressList(bad));
});

test('the trading list: first read is a baseline, a later arrival is one sign', async () => {
  const db = open(), env = { DB: db }, count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM signs WHERE kind = 'approved' AND at > '2026-12-01'").first()).n;
  await add(db, 'hoodeth:aaa', A); await add(db, 'hoodeth:bbb', B);
  let list = [A, C];
  const call = async (m, [{ to }]) => { assert.equal(to, MM); return abi(...list); };
  const one = await approved(env, call); assert.equal(one.on_list, 2); assert.equal(one.first, 0);
  assert.equal(await count(), 0);
  list = [A, B, C];
  assert.equal((await approved(env, call)).first, 1);
  assert.equal((await approved(env, call)).first, 0);
  assert.equal(await count(), 1);
  list = [A]; await approved(env, call); list = [A, B]; await approved(env, call);
  assert.equal(await count(), 1, 'leaving and coming back does not repeat the sign');
  await assert.rejects(approved(env, async () => '0x'), /did not read/);
});

test('the two past dates are stored once, with their block', async () => {
  const r = (await open().prepare("SELECT token_key, at, ref FROM signs WHERE kind = 'approved' ORDER BY at").all()).results.map((x) => ({ ...x }));
  assert.deepEqual(r, [{ token_key: 'hoodeth:cashcat', at: '2026-08-05T10:32:17Z', ref: 'block 28416243' }, { token_key: 'hoodeth:pons', at: '2026-09-01T10:45:33Z', ref: 'block 51658595' }]);
});

test('dust sent to the trading contract is not a holding', () => {
  assert.equal(holds(1n, 10n ** 27n), false); assert.equal(holds(10n ** 21n, 10n ** 27n), true); assert.equal(holds(0n, 10n), false); assert.equal(holds(5n, null), true);
});

test('one hostile contract cannot blind the rest of a batch', async () => {
  const call = async (l) => { if (l.includes('bad')) throw Object.assign(new Error('out of gas'), { contract: true }); return l.map((x) => `ok ${x}`); };
  assert.deepEqual(await multicallEach(['a', 'b', 'bad', 'c', 'd'], 'latest', call), ['ok a', 'ok b', null, 'ok c', 'ok d']);
});

test('network addresses are stored scrambled and forgotten after a day', async () => {
  const req = (ip) => new Request('http://x', { headers: { 'cf-connecting-ip': ip } }), k = await ipKey('watch', req('203.0.113.9'));
  assert.equal(k, await ipKey('watch', req('203.0.113.9'))); assert.notEqual(k, await ipKey('watch', req('203.0.113.8'))); assert.notEqual(k, await ipKey('seal', req('203.0.113.9'))); assert.ok(!k.includes('203.0'));
  const db = open(), put = (id, at) => db.prepare("INSERT INTO watches (id, url, secret, created_at, ip_hash) VALUES (?, 'https://x', 's', ?, ?)").bind(id, at, k).run();
  await put('old', new Date(Date.now() - 2 * 864e5).toISOString()); await put('new', new Date().toISOString());
  await forgetIps(db);
  assert.deepEqual((await db.prepare('SELECT id, ip_hash FROM watches ORDER BY id').all()).results.map((r) => [r.id, r.ip_hash === k]), [['new', true], ['old', false]]);
});

test('market data: other chains, bad addresses and direction tricks are dropped; pools add up', () => {
  const p = (o) => ({ chainId: 'robinhood', baseToken: { address: A, symbol: 'CAT', name: 'Cat' }, liquidity: { usd: 100 }, volume: { h24: 5 }, txns: { h24: { buys: 1, sells: 2 } }, priceUsd: '0.5', url: 'https://dexscreener.com/robinhood/x', ...o });
  const [t, ...rest] = byContract([p(), p({ liquidity: { usd: 900 }, priceUsd: '0.6', url: 'javascript:alert(1)' }), p({ chainId: 'base' }), p({ baseToken: { address: 'zz', symbol: 'X' } }), null, p({ baseToken: { address: B, symbol: 'C\u202eAT', name: 'x' }, liquidity: null })]);
  assert.equal(t.liquidity_usd, 1000); assert.equal(t.pools, 2); assert.equal(t.price_usd, 0.6); assert.equal(t.url, null); assert.equal(rest.length, 1); assert.equal(rest[0].symbol, 'CAT');
  assert.deepEqual(byContract(null), []);
});

test('contract check: a missing answer is unknown, never safe', () => {
  const c = checksOf({ is_honeypot: '0', sell_tax: '0.05', hidden_owner: '0' });
  assert.equal(c.honeypot, false); assert.equal(c.sell_tax_pct, 5); assert.equal(c.mintable, null); assert.equal(c.hidden_owner, null); assert.equal(c.holders, null);
  assert.equal(checksOf({ hidden_owner: '0', can_take_back_ownership: '1' }).hidden_owner, true); assert.equal(checksOf(null), null);
});

test('a node fault is thrown, not read as an empty contract, and splitting is capped', async () => {
  const { brokeInCall } = await import('../worker/sources.js');
  assert.equal(brokeInCall({ code: 3, message: 'execution reverted' }), true);
  assert.equal(brokeInCall({ code: -32000, message: 'out of gas' }), true);
  for (const e of [null, { code: 429, message: 'rate limit exceeded' }, { code: -32000, message: 'request timed out' }, { code: -32000, message: 'header not found' }, { code: -32603, message: 'internal error' }]) assert.equal(brokeInCall(e), false);
  await assert.rejects(multicallEach(['a', 'b'], 'latest', async () => { throw new Error('rpc eth_call 429'); }), /429/);
  let n = 0;
  const all = await multicallEach(Array.from({ length: 400 }, (_, i) => i), 'latest', async () => { n++; throw Object.assign(new Error('x'), { contract: true }); });
  assert.equal(n, 256); assert.equal(all.length, 400); assert(all.every((x) => x === null));
});

test('a contract whose own error text looks like a node fault only silences itself', async () => {
  const call = async (l) => { if (l.includes('bad')) throw Object.assign(new Error('execution reverted: rate limit timeout'), { contract: false }); return l.map((x) => `ok ${x}`); };
  assert.deepEqual(await multicallEach(['a', 'bad', 'b'], 'latest', call), ['ok a', null, 'ok b']);
});

test('an IPv6 customer counts as one visitor', () => {
  assert.equal(network('2001:db8:1:2::5'), network('2001:0db8:0001:0002:ffff:1:2:3')); assert.notEqual(network('2001:db8:1:2::5'), network('2001:db8:1:3::5'));
  assert.equal(network('::ffff:203.0.113.9'), '203.0.113.9'); assert.equal(network('203.0.113.9'), '203.0.113.9'); assert.equal(network('unknown'), 'unknown'); assert.equal(network('::1'), '0:0:0:0::/64');
});

test('free accounts cannot use up the places of the others', async () => {
  const { create } = await import('../worker/watch.js'), db = open(), at = new Date().toISOString();
  await db.batch(Array.from({ length: 5000 }, (_, i) => db.prepare("INSERT INTO watches (id, url, secret, created_at, ip_hash) VALUES (?, 'https://x', 's', ?, '')").bind(`w${i}`, at)));
  const go = (watches) => create(new Request('http://x', { method: 'POST', body: JSON.stringify({ url: 'https://hooks.site.com/a' }) }), { DB: db }, (b, s) => ({ b, s }), { account: { id: watches } }, { watches });
  assert.equal((await go(3)).s, 503); assert.equal((await go(10)).s, 201);
  await db.batch(Array.from({ length: 1000 }, (_, i) => db.prepare("INSERT INTO watches (id, url, secret, created_at, ip_hash) VALUES (?, 'https://x', 's', ?, '')").bind(`t${i}`, at)));
  assert.equal((await go(10)).s, 503);
});
