import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from 'node:crypto';
import * as push from '../worker/push.js';

const un = (s) => Buffer.from(s, 'base64url');
const json = (b, status = 200) => Response.json(b, { status });
const sign = (id, o = {}) => ({ id, kind: 'registry', symbol: 'CASHCAT', token_kind: 'token', at: '2026-12-14T01:00:00Z', note: 'Added', source_url: 'https://github.com/x', ...o });

function browser(host = 'fcm.googleapis.com', path = '/fcm/send/abc') {
  const e = createECDH('prime256v1'); e.generateKeys(); const auth = Buffer.alloc(16, 7);
  const mac = (k, ...d) => { const h = createHmac('sha256', k); d.forEach((x) => h.update(x)); return h.digest(); };
  return { sub: { endpoint: `https://${host}${path}`, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
    open(b) { const salt = b.subarray(0, 16), them = b.subarray(21, 86), one = Buffer.from([1]), prk = mac(salt, mac(mac(auth, e.computeSecret(them)), 'WebPush: info\0', e.getPublicKey(), them, one));
      const d = createDecipheriv('aes-128-gcm', mac(prk, 'Content-Encoding: aes128gcm\0', one).subarray(0, 16), mac(prk, 'Content-Encoding: nonce\0', one).subarray(0, 12));
      d.setAuthTag(b.subarray(-16)); const p = Buffer.concat([d.update(b.subarray(86, -16)), d.final()]); assert.equal(p.at(-1), 2); return JSON.parse(p.subarray(0, -1)); } };
}
function world(t) {
  const db = new DatabaseSync(':memory:'), got = [], recent = [sign(10, { kind: 'lock', symbol: 'X' }), sign(9)];
  db.exec("CREATE TABLE signs (id INTEGER PRIMARY KEY); INSERT INTO signs VALUES (10); CREATE TABLE alert_counts (k TEXT, day TEXT, n INTEGER, PRIMARY KEY (k, day));");
  db.exec(readFileSync(new URL('../migrations/0027_push.sql', import.meta.url), 'utf8'));
  const stmt = (sql, a = []) => ({ bind: (...x) => stmt(sql, x), first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }), run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...a).changes) } }) });
  const env = { DB: { prepare: (s) => stmt(s) }, PUSH_KEYS: push.newKeys(), status: 201 };
  const real = globalThis.fetch; globalThis.fetch = async (url, init) => { got.push({ url, ...init }); return new Response(null, { status: env.status }); }; t.after(() => { globalThis.fetch = real; });
  const call = (method, path, body) => { const u = new URL(path, 'https://foreglow.cloud'); return push.open(new Request(u, { method, body: body && JSON.stringify(body), headers: { 'cf-connecting-ip': '203.0.113.9' } }), env, u, json, async () => recent); };
  return { env, got, call, rows: () => db.prepare('SELECT * FROM pushes').all() };
}

test('encryption matches the example in RFC 8291', () => {
  const sub = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const out = push.encrypt(sub, 'When I grow up, I want to be a watermelon', { salt: un('DGv6ra1nlYgDCS1FRnbzlw'), priv: un('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') });
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('only real push services and real keys are taken', () => {
  const ok = browser().sub;
  assert.equal(push.checkSubscription(ok).endpoint, ok.endpoint);
  for (const h of ['web.push.apple.com', 'updates.push.services.mozilla.com']) assert.ok(push.checkSubscription(browser(h).sub));
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'https://notpush.apple.com/x', `${ok.endpoint}#1`, `${ok.endpoint}#`, `${ok.endpoint}?a=1`, `${ok.endpoint}?`, `${ok.endpoint}/`, 'https://fcm.googleapis.com/fcm/send/%61bc', 'https://fcm.googleapis.com/fcm//send/abc', '']) assert.throws(() => push.checkSubscription({ ...ok, endpoint }), { message: 'subscription_invalid' }, endpoint);
  assert.throws(() => push.checkSubscription({ ...ok, keys: { ...ok.keys, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url') } }));
  assert.throws(() => push.checkSubscription({ ...ok, keys: { ...ok.keys, auth: 'AAAA' } }));
  const win = (q) => push.checkSubscription(browser('wns2-par02p.notify.windows.com', `/w/${q}`).sub).endpoint;
  assert.equal(win('?token=BQY%2ba%3d'), win('?%74oken=BQ%59%2Ba='));
  for (const q of ['', '?token=', '?token=a&x=1', '?token=a&token=a', '?x=a', '?token=a b']) assert.throws(() => win(q), q);
  assert.throws(() => push.checkSubscription(null));
});

test('turn on, a readable test arrives, turn off deletes', async (t) => {
  const w = world(t), b = browser();
  const r = await (await w.call('POST', '/v1/push', { subscription: b.sub, symbols: ['cashcat'] })).json();
  assert.equal(b.open(w.got[0].body).url, '/t/CASHCAT');
  const [, tok, k] = /^vapid t=([^,]+), k=(.+)$/.exec(w.got[0].headers.authorization), [h, p, s] = tok.split('.'), pub = un(k);
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } }), dsaEncoding: 'ieee-p1363' }, un(s)));
  assert.equal(JSON.parse(un(p)).aud, 'https://fcm.googleapis.com');
  assert.ok(!JSON.stringify(w.rows()).includes(r.stop), 'only the hash of the stop code is stored');
  assert.equal((await w.call('DELETE', '/v1/push', { id: r.id, stop: 'x' })).status, 404);
  assert.equal((await w.call('DELETE', '/v1/push', { id: r.id, stop: r.stop })).status, 200);
  assert.equal(w.rows().length, 0);
});

test('one row per browser, a dead address is never stored, limits hold', async (t) => {
  const w = world(t), b = browser();
  await w.call('POST', '/v1/push', { subscription: b.sub }); await w.call('POST', '/v1/push', { subscription: b.sub, kinds: ['listing'] });
  assert.equal(w.rows().length, 1); assert.equal(w.rows()[0].kinds, '["listing"]');
  w.env.status = 410;
  assert.equal((await w.call('POST', '/v1/push', { subscription: browser(undefined, '/fcm/send/z').sub })).status, 502);
  assert.equal(w.rows().length, 1);
  w.env.status = 201; let last; for (let i = 0; i < 9; i++) last = await w.call('POST', '/v1/push', { subscription: b.sub });
  assert.equal(last.status, 429);
});

test('delivery: matches only, no repeats, a dropped browser is deleted, an outage waits', async (t) => {
  const w = world(t), b = browser();
  await w.call('POST', '/v1/push', { subscription: b.sub, symbols: ['CASHCAT'] }); w.got.length = 0;
  let all = [sign(11, { symbol: 'NVDA' })]; const pick = async (after) => all.filter((s) => s.id > after), run = () => push.deliver(w.env, pick);
  await run(); assert.equal(w.got.length, 0); assert.equal(w.rows()[0].last_sign_id, 11);
  all.push(sign(12), sign(13, { kind: 'lock' }), sign(14, { kind: 'listing' }));
  w.env.status = 503; await run(); assert.equal(w.rows()[0].last_sign_id, 11); assert.equal(w.rows()[0].fails, 1);
  w.env.status = 201; w.got.length = 0; await run(); await run();
  assert.equal(w.got.length, 1); assert.match(b.open(w.got[0].body).title, /^2 new signs: CASHCAT/);
  all.push(sign(15)); w.env.status = 410; await run(); assert.equal(w.rows().length, 0);
});

test('a stranger’s ticker is never shown as a known token', () => {
  const n = push.notice([sign(1, { kind: 'lock', symbol: 'visit evil.com', token_kind: null, unverified: 1, note: 'x' })]);
  assert.ok(!JSON.stringify(n).includes('evil')); assert.equal(n.url, '/signs');
});
