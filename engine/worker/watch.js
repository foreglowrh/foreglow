// Watchlist alerts. A watch is a webhook URL plus optional symbols and kinds. After each poll, new signs that
// match are POSTed to it. Discord and Slack webhook URLs get their own message shape; any other URL gets JSON
// signed with HMAC-SHA256 over the raw body (header X-Foreglow-Signature: sha256=<hex>), keyed by the secret that
// was returned once, when the watch was made. The same secret deletes the watch.
import { ipKey } from './ip.js';

export const KINDS = ['registry', 'ofc', 'proposed', 'oracle', 'listing', 'contract', 'approved', 'trading_contract', 'lock', 'check'];
const MAX_PER_IP_HOUR = 5;
const MAX_NEW_PER_IP_DAY = 10; // the address value is forgotten after a day, so the lasting caps are per account and in total
const MAX_ACTIVE = 5000; // free accounts, which cost nothing to make, stop here
const MAX_TOTAL = 6000; // everyone; the places in between are kept for partner and holder accounts
const MAX_FAILS = 5;
const BATCH = 20;

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

export async function hmac(secret, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}

/** Only public https hosts. Returns the normalised URL or throws with a reason. */
export function checkUrl(input) {
  let u;
  try { u = new URL(String(input)); } catch { throw new Error('url_invalid'); }
  if (u.protocol !== 'https:') throw new Error('url_https_only');
  if (u.username || u.password) throw new Error('url_no_credentials');
  if (u.port && u.port !== '443') throw new Error('url_port_443_only');
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.startsWith('[') || /(^|\.)(localhost|local|internal|test|invalid|example)$/.test(h)) throw new Error('url_public_host_only');
  if (h === 'foreglow.cloud' || h.endsWith('.foreglow.cloud')) throw new Error('url_not_self');
  if (u.href.length > 500) throw new Error('url_too_long');
  return u.href;
}

export function filters(body) {
  const symbols = [...new Set((Array.isArray(body.symbols) ? body.symbols : []).map((s) => String(s).toUpperCase().trim()))]
    .filter((s) => /^[A-Z0-9.]{1,24}$/.test(s));
  const kinds = [...new Set(Array.isArray(body.kinds) ? body.kinds.map(String) : [])].filter((k) => KINDS.includes(k));
  if (symbols.length > 50) throw new Error('too_many_symbols');
  return { symbols, kinds };
}

export function matches(w, s) {
  const symbols = JSON.parse(w.symbols), kinds = JSON.parse(w.kinds);
  if (kinds.length && !kinds.includes(s.kind)) return false;
  // A lock of a token outside the registry carries whatever ticker its maker chose, so it never stands for that ticker.
  if (symbols.length && (s.unverified || !symbols.includes(String(s.symbol ?? '').toUpperCase()))) return false;
  return true;
}

export const LABEL = { registry: 'Custody registry', ofc: 'BitGo OFC list', proposed: 'BitGo pull request', oracle: 'Oracle feed', listing: 'App listing', contract: 'Contract change', approved: 'Trading list', trading_contract: 'Trading contract', lock: 'HoodLock', check: 'Enclaus check' };
// Text from strangers reaches signs in three ways: the ticker and name of a token outside the registry, the ticker of
// one someone asked us to watch, and a pull request, which anyone can open. Messages show none of it as written.
// Only a token in BitGo's registry is trusted by name; any other ticker is shown only if it is letters, digits, _ or -.
const TICKER = /^\$?[A-Za-z0-9_-]{1,24}$/;
const inRegistry = (s) => !!s.token_kind && s.token_kind !== 'watched';
const shown = (s) => !s.symbol || inRegistry(s) || TICKER.test(s.symbol);
const outside = (s) => !!s.unverified || s.token_kind === 'watched' || (s.kind === 'proposed' && !!s.symbol && !inRegistry(s));
/** The token's name in a message, marked when the token is not in the registry. */
export const tokenLabel = (s) => (shown(s) ? s.symbol ?? 'Robinhood Chain' : 'A token') + (outside(s) ? ' (not in the registry)' : '');
/** The note in a message. A pull request's title is left out; in a lock note a ticker
 *  that is not shown is cut out at its one known place, just before the address, so it cannot blank out our own words. */
export function noteText(s) {
  if (s.kind === 'proposed') return 'A pull request names this token. Read it at the source.';
  const n = String(s.note ?? '');
  if (shown(s)) return n;
  const m = s.kind === 'lock' && /^(HoodLock (?:lock|burn|vesting) #\d+: [\d,.]+ ).*( \(0x[0-9a-f]{4}…[0-9a-f]{4}\) (?:locked until|sent to|vesting from) [^()]*)$/s.exec(n);
  if (m) return `${m[1]}of a token${m[2]}`;
  return n.includes(s.symbol) ? 'Read it at the source.' : n;
}
export const line = (s, safe = (x) => x) => `${LABEL[s.kind] ?? s.kind} · ${safe(tokenLabel(s))} · ${s.at.slice(0, 16).replace('T', ' ')} UTC · ${safe(noteText(s))} · ${s.source_url}`;
const forDiscord = (x) => x.replace(/[\\*_~`|>#[\]()<]/g, '\\$&');
const forSlack = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Body for one delivery, shaped for the receiving host. */
export function payload(url, signs) {
  const h = new URL(url).hostname;
  const text = (safe) => `Foreglow: ${signs.length} new sign${signs.length > 1 ? 's' : ''}. A sign is a public record, not a prediction.\n${signs.map((s) => line(s, safe)).join('\n')}`.slice(0, 1900);
  if (h === 'discord.com' || h === 'discordapp.com') return { content: text(forDiscord), allowed_mentions: { parse: [] } };
  if (h === 'hooks.slack.com') return { text: text(forSlack) };
  return { type: 'foreglow.signs', sent_at: new Date().toISOString(), signs };
}

/** Alerts in use on an account: live webhooks plus Telegram and email alerts that have not been stopped. */
export async function used(db, accountId) {
  const r = await db.prepare("SELECT (SELECT COUNT(*) FROM watches WHERE account_id = ?1 AND disabled = 0) + (SELECT COUNT(*) FROM alerts WHERE account_id = ?1 AND status != 'stopped') AS n").bind(accountId).first();
  return r?.n ?? 0;
}

export async function create(req, env, json, w = null, limits = null) {
  if (!w || w.invalid) return json({ error: 'account_required', hint: 'Sign in with your wallet at https://foreglow.cloud/account to set up alerts.' }, 401, 0);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'json_body_required' }, 400, 0);
  let url, f;
  try { url = checkUrl(body.url); f = filters(body); } catch (e) { return json({ error: e.message }, 400, 0); }
  const db = env.DB;
  const ip = await ipKey('watch', req);
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const [recent, today, active] = await Promise.all([
    db.prepare('SELECT COUNT(*) n FROM watches WHERE ip_hash = ? AND created_at > ?').bind(ip, hourAgo).first(),
    db.prepare('SELECT COUNT(*) n FROM watches WHERE ip_hash = ? AND created_at > ?').bind(ip, new Date(Date.now() - 86400e3).toISOString()).first(),
    db.prepare('SELECT COUNT(*) n FROM watches WHERE disabled = 0').first(),
  ]);
  if (recent.n >= MAX_PER_IP_HOUR) return json({ error: 'rate_limited', hint: `${MAX_PER_IP_HOUR} watches per hour` }, 429, 0);
  if (today.n >= MAX_NEW_PER_IP_DAY) return json({ error: 'rate_limited', hint: `${MAX_NEW_PER_IP_DAY} new watches a day` }, 429, 0);
  if (active.n >= MAX_ACTIVE * 0.8) console.error(`webhooks: ${active.n} of ${MAX_ACTIVE} free places in use`);
  if (active.n >= ((limits?.watches ?? 3) > 3 ? MAX_TOTAL : MAX_ACTIVE)) return json({ error: 'too_many_watches', hint: 'All webhook places are in use. Try again later.' }, 503, 0);
  const cap = limits?.watches ?? 3;
  if ((await used(db, w.account.id)) >= cap) return json({ error: 'too_many_watches', hint: `${cap} alerts on this account, Telegram and email included` }, 429, 0);
  const id = rand(8), secret = rand(24);
  const last = (await db.prepare('SELECT COALESCE(MAX(id), 0) m FROM signs').first()).m;
  await db.prepare('INSERT INTO watches (id, url, secret, symbols, kinds, created_at, ip_hash, last_sign_id, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, url, secret, JSON.stringify(f.symbols), JSON.stringify(f.kinds), new Date().toISOString(), ip, last, w.account.id).run();
  return json({ id, secret, url, symbols: f.symbols, kinds: f.kinds, note: 'Keep the secret: it is shown once. It verifies X-Foreglow-Signature and deletes the watch (DELETE /v1/watch/{id} with header X-Foreglow-Secret).' }, 201, 0);
}

async function owned(req, env, id) {
  const w = await env.DB.prepare('SELECT * FROM watches WHERE id = ?').bind(id).first();
  const given = req.headers.get('x-foreglow-secret') ?? '';
  if (!w || given.length !== w.secret.length) return null;
  // Compare digests so the check takes the same time whatever the input.
  return (await sha(given)) === (await sha(w.secret)) ? w : null;
}

export async function get(req, env, id, json) {
  const w = await owned(req, env, id);
  if (!w) return json({ error: 'not_found' }, 404, 0);
  return json({ id: w.id, url: w.url, symbols: JSON.parse(w.symbols), kinds: JSON.parse(w.kinds), created_at: w.created_at, disabled: !!w.disabled, fails: w.fails, last_status: w.last_status, last_at: w.last_at }, 200, 0);
}

export async function remove(req, env, id, json) {
  const w = await owned(req, env, id);
  if (!w) return json({ error: 'not_found' }, 404, 0);
  await env.DB.prepare('DELETE FROM watches WHERE id = ?').bind(id).run();
  return json({ deleted: id }, 200, 0);
}

/** Cron: deliver new signs to every active watch. selectSigns(afterId, limit) returns signs with symbol. */
export async function deliver(env, selectSigns) {
  const db = env.DB;
  const watches = (await db.prepare('SELECT * FROM watches WHERE disabled = 0').all()).results;
  if (!watches.length) return { watches: 0, sent: 0 };
  // Each webhook reads from its own position, so one that is far behind cannot hold back the others.
  const reads = new Map(), after = (id) => { if (!reads.has(id)) reads.set(id, selectSigns(id, 200)); return reads.get(id); };
  let sent = 0;
  const one = async (w) => {
    const fresh = await after(w.last_sign_id);
    const mine = fresh.filter((s) => s.id > w.last_sign_id && matches(w, s)).slice(0, BATCH);
    const top = fresh.filter((s) => s.id > w.last_sign_id).reduce((m, s) => Math.max(m, s.id), w.last_sign_id);
    if (!mine.length) {
      if (top > w.last_sign_id) await db.prepare('UPDATE watches SET last_sign_id = ? WHERE id = ?').bind(top, w.id).run();
      return;
    }
    const body = JSON.stringify(payload(w.url, mine));
    let status;
    try {
      const r = await (env.SEND ?? fetch)(w.url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', 'user-agent': 'foreglow-watch', 'x-foreglow-watch': w.id, 'x-foreglow-signature': `sha256=${await hmac(w.secret, body)}` },
        body,
        signal: AbortSignal.timeout(8000),
      });
      status = r.status;
    } catch (e) { status = 0; }
    const ok = status >= 200 && status < 300;
    // A delivered batch moves the cursor past the newest sign it covered; a failed one is retried next poll.
    const cursor = ok ? (mine.length === BATCH ? mine.at(-1).id : top) : w.last_sign_id;
    const fails = ok ? 0 : w.fails + 1;
    await db.prepare('UPDATE watches SET last_sign_id = ?, fails = ?, disabled = ?, last_status = ?, last_at = ? WHERE id = ?')
      .bind(cursor, fails, fails >= MAX_FAILS ? 1 : 0, String(status), new Date().toISOString(), w.id).run();
    if (ok) sent++;
  };
  // Ten at a time, so slow receivers cannot hold up the next read of the sources. What is left goes out next time.
  const queue = [...watches].sort((a, b) => a.fails - b.fails), end = Date.now() + 120e3;
  await Promise.all(Array.from({ length: 10 }, async () => { while (queue.length && Date.now() < end) await one(queue.shift()); }));
  return { watches: watches.length, sent };
}
