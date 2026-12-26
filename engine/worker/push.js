// Browser notifications (Web Push), written against RFC 8291 (encryption), RFC 8188 (aes128gcm) and RFC 8292 (VAPID).
// The push service of the browser's maker carries the message but cannot read it.
import { createCipheriv, createECDH, createHash, createHmac, createPrivateKey, randomBytes, sign as ecSign } from 'node:crypto';
import { filters, LABEL, tokenLabel, noteText } from './watch.js';
import { wants } from './alerts.js';

const b64 = (b) => Buffer.from(b).toString('base64url');
const un = (s) => Buffer.from(String(s ?? ''), 'base64url');
const mac = (k, ...d) => { const h = createHmac('sha256', k); for (const x of d) h.update(x); return h.digest(); };

/** A new key pair for this server, as { pub, priv } in base64url. */
export function newKeys() { const e = createECDH('prime256v1'); e.generateKeys(); return { pub: b64(e.getPublicKey()), priv: b64(Buffer.concat([Buffer.alloc(32), e.getPrivateKey()]).subarray(-32)) }; }

// Only the push services browsers really use, so a made-up address cannot make this server call somewhere else.
const HOSTS = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

/** Checks what the browser sent and keeps only the three parts that are used. */
export function checkSubscription(s) {
  const bad = () => { throw new Error('subscription_invalid'); };
  let u; try { u = new URL(s?.endpoint); } catch { bad(); }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.href.length > 1000 || !HOSTS.some((h) => h.test(u.hostname))) bad();
  // One browser, one spelling. The path has no escapes, empty or dot parts; only Windows has a query, exactly one token,
  // which is written again in one encoding.
  if (!/^(\/[A-Za-z0-9_:=.~-]+)+\/?$/.test(u.pathname) || u.href.includes('#')) bad();
  let endpoint = u.origin + u.pathname;
  if (u.hostname.endsWith('.notify.windows.com')) {
    const q = [...u.searchParams], t = q[0]?.[1] ?? '';
    if (u.pathname !== '/w/' || q.length !== 1 || q[0][0] !== 'token' || !/^[A-Za-z0-9+/=_-]+$/.test(t)) bad();
    endpoint += `?token=${encodeURIComponent(t)}`;
  } else if (u.href.includes('?') || u.pathname.endsWith('/')) bad();
  const p = un(s.keys?.p256dh), a = un(s.keys?.auth);
  if (p.length !== 65 || p[0] !== 4 || a.length !== 16) bad();
  try { const e = createECDH('prime256v1'); e.generateKeys(); e.computeSecret(p); } catch { bad(); } // must be a point on the curve
  return { endpoint, p256dh: b64(p), auth: b64(a) };
}

/** The encrypted body for one message. `fixed` is for the RFC's test vector only. */
export function encrypt(sub, text, fixed = null) {
  const ua = un(sub.p256dh), e = createECDH('prime256v1'), salt = fixed?.salt ?? randomBytes(16);
  if (fixed) e.setPrivateKey(fixed.priv); else e.generateKeys();
  const mine = e.getPublicKey();
  const ikm = mac(mac(un(sub.auth), e.computeSecret(ua)), 'WebPush: info\0', ua, mine, Buffer.from([1]));
  const prk = mac(salt, ikm);
  const key = mac(prk, 'Content-Encoding: aes128gcm\0', Buffer.from([1])).subarray(0, 16), iv = mac(prk, 'Content-Encoding: nonce\0', Buffer.from([1])).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', key, iv), size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([65]), mine, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

/** The signed header that tells the push service which server is calling. */
export function vapid(keys, endpoint, subject, now = Date.now()) {
  const pub = un(keys.pub), key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)), d: keys.priv } });
  const body = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }))}`;
  return `vapid t=${body}.${b64(ecSign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }))}, k=${keys.pub}`;
}

/** Sends one message. gone: the browser dropped the subscription. later: try again at the next read. */
export async function send(keys, sub, message, subject) {
  const r = await fetch(sub.endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000), body: encrypt(sub, JSON.stringify(message)),
    headers: { authorization: vapid(keys, sub.endpoint, subject), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' } }).catch(() => null);
  if (!r) return { ok: false, status: 'unreachable', later: true };
  await r.body?.cancel().catch(() => {});
  return { ok: r.status >= 200 && r.status < 300, status: String(r.status), gone: r.status === 404 || r.status === 410, later: r.status === 429 || r.status >= 500 };
}

/* ---------- /v1/push: turn on, test, turn off. No account: the browser keeps a stop code. ---------- */
const SITE = 'https://foreglow.cloud';
const MAX_FAILS = 100, REFUSED = 20, MAX_SENDS = 500, SHOW = 4;
export const LIMITS = { per_ip_day: 10, tests_day: 5, total: 5000 };
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const day = () => new Date().toISOString().slice(0, 10);
async function take(db, k, max) {
  const r = await db.prepare('INSERT INTO alert_counts (k, day, n) VALUES (?, ?, 1) ON CONFLICT (k, day) DO UPDATE SET n = n + 1 RETURNING n').bind(k, day()).first();
  return (r?.n ?? max + 1) <= max;
}

/** What the notification shows. Text from strangers is handled by tokenLabel and noteText, as in every other channel. */
export function notice(signs, { test = false } = {}) {
  const names = [...new Set(signs.map(tokenLabel))], n = signs.length;
  const one = n === 1 ? signs[0] : null;
  const title = test ? 'Test: this is how a sign looks' : one ? `${LABEL[one.kind] ?? one.kind}: ${tokenLabel(one)}` : `${n} new signs: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  const body = one ? `${test ? `${LABEL[one.kind] ?? one.kind}, ${tokenLabel(one)}. ` : ''}${noteText(one)}` : signs.slice(0, SHOW).map((s) => `${LABEL[s.kind] ?? s.kind}: ${tokenLabel(s)}`).join('\n') + (n > SHOW ? `\n${n - SHOW} more` : '');
  const known = one && !one.unverified && one.token_kind && one.token_kind !== 'watched' && /^[A-Za-z0-9.]{1,24}$/.test(one.symbol ?? '');
  return { title: title.slice(0, 120), body: body.slice(0, 400), url: known ? `/t/${one.symbol}` : '/signs' };
}

const row = async (db, b) => {
  const r = /^[0-9a-f]{16}$/.test(b?.id ?? '') ? await db.prepare('SELECT * FROM pushes WHERE id = ?').bind(b.id).first() : null;
  return r && sha(b.stop ?? '') === r.stop_hash ? r : null;
};

export async function open(req, env, url, json, selectRecent) {
  const p = url.pathname, db = env.DB, keys = env.PUSH_KEYS;
  if (p === '/v1/push' && req.method === 'GET') return json({ ready: !!keys, key: keys?.pub ?? null }, 200, 0);
  if (!keys) return json({ error: 'push_off', hint: 'Browser notifications are not set up here.' }, 503, 0);
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== 'object') return json({ error: 'json_body_required' }, 400, 0);
  const test = async (r) => {
    const recent = await selectRecent(200), s = recent.find((x) => wants(r, x)) ?? recent.find((x) => x.kind !== 'lock') ?? recent[0];
    return s ? send(keys, JSON.parse(r.sub), notice([s], { test: true }), SITE) : { ok: false, status: 'no_signs' };
  };
  if (p === '/v1/push' && req.method === 'POST') {
    let sub, f;
    try { sub = checkSubscription(b.subscription); f = filters(b); } catch (e) { return json({ error: e.message, hint: { subscription_invalid: 'This browser’s push address was not accepted.', too_many_symbols: '50 tokens at most.' }[e.message] }, 400, 0); }
    if (!(await take(db, `push:i:${sha(`push:${req.headers.get('cf-connecting-ip') ?? 'unknown'}`)}`, LIMITS.per_ip_day))) return json({ error: 'rate_limited', hint: `${LIMITS.per_ip_day} changes a day. Try again tomorrow (UTC).` }, 429, 0);
    const h = sha(sub.endpoint), was = await db.prepare('SELECT id FROM pushes WHERE endpoint_hash = ?').bind(h).first();
    if (!was && (await db.prepare('SELECT COUNT(*) n FROM pushes').first()).n >= LIMITS.total) return json({ error: 'full', hint: 'No more browsers can be added right now. The Atom feed and webhooks still work.' }, 503, 0);
    const id = randomBytes(8).toString('hex'), stop = randomBytes(24).toString('hex');
    const last = (await db.prepare('SELECT COALESCE(MAX(id), 0) m FROM signs').first()).m;
    const r = { id, sub: JSON.stringify(sub), symbols: JSON.stringify(f.symbols), kinds: JSON.stringify(f.kinds) };
    // The first message proves the address works; one that does not is never stored.
    const t = await test(r);
    if (!t.ok && t.status !== 'no_signs') return json({ error: 'not_delivered', hint: `The browser's push service did not take the test (${t.status}). Try again in a minute.` }, 502, 0);
    await db.prepare('INSERT INTO pushes (id, endpoint_hash, sub, stop_hash, symbols, kinds, created_at, last_sign_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (endpoint_hash) DO UPDATE SET id = excluded.id, sub = excluded.sub, stop_hash = excluded.stop_hash, symbols = excluded.symbols, kinds = excluded.kinds, fails = 0, last_sign_id = excluded.last_sign_id')
      .bind(id, h, r.sub, sha(stop), r.symbols, r.kinds, new Date().toISOString(), last).run();
    return json({ id, stop, ...f }, 201, 0);
  }
  const mine = await row(db, b);
  if (!mine) return json({ error: 'not_found', hint: 'This browser is no longer on the list. Turn notifications on again.' }, 404, 0);
  if (p === '/v1/push' && req.method === 'DELETE') { await db.prepare('DELETE FROM pushes WHERE id = ?').bind(mine.id).run(); return json({ deleted: mine.id }, 200, 0); }
  if (p === '/v1/push/test' && req.method === 'POST') {
    if (!(await take(db, `push:t:${mine.endpoint_hash}`, LIMITS.tests_day))) return json({ error: 'rate_limited', hint: `${LIMITS.tests_day} tests a day.` }, 429, 0);
    const t = await test(mine);
    return t.ok ? json({ sent: true }, 200, 0) : json({ error: 'not_delivered', hint: `The test did not arrive (${t.status}).` }, 502, 0);
  }
  return json({ error: 'method_not_allowed' }, 405, 0);
}

/** After each read: new signs to every browser that wants them. Ten at a time. */
export async function deliver(env, selectSigns, out = send) {
  const db = env.DB;
  if (!env.PUSH_KEYS) return { browsers: 0, sent: 0 };
  const rows = (await db.prepare('SELECT * FROM pushes ORDER BY fails, last_sign_id LIMIT ?').bind(LIMITS.total).all()).results;
  const reads = new Map(), todo = [];
  for (const a of rows) {
    if (!reads.has(a.last_sign_id)) reads.set(a.last_sign_id, await selectSigns(a.last_sign_id, 200));
    const next = reads.get(a.last_sign_id);
    if (!next.length) continue;
    const top = next.at(-1).id, mine = next.filter((s) => wants(a, s));
    if (!mine.length) await db.prepare('UPDATE pushes SET last_sign_id = ? WHERE id = ?').bind(top, a.id).run();
    else if (todo.length < MAX_SENDS) todo.push({ a, top, mine });
  }
  let sent = 0;
  const one = async ({ a, top, mine }) => {
    const r = await out(env.PUSH_KEYS, JSON.parse(a.sub), notice(mine), SITE).catch(() => ({ ok: false, status: 'failed' }));
    if (r.ok) { sent++; await db.prepare('UPDATE pushes SET last_sign_id = ?, fails = 0 WHERE id = ?').bind(top, a.id).run(); return; }
    // Five refusals, or about a day of a service that does not answer, and the row goes. Failing rows wait behind healthy ones.
    const fails = a.fails + (r.later ? 1 : REFUSED);
    if (r.gone || fails >= MAX_FAILS) await db.prepare('DELETE FROM pushes WHERE id = ?').bind(a.id).run();
    else await db.prepare('UPDATE pushes SET fails = ? WHERE id = ?').bind(fails, a.id).run();
  };
  for (let i = 0; i < todo.length; i += 10) await Promise.all(todo.slice(i, i + 10).map(one));
  return { browsers: rows.length, sent };
}
