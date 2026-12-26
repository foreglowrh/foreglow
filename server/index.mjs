// The web server: the sign engine's API, our own additions, the built site, and the scheduled reads.
import { createServer } from 'node:http';
import { readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { send as sendHook, probe } from './send.mjs';
import { existsSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { openD1 } from './d1.mjs';
import * as extra from './extra.mjs';
import { market } from './market.mjs';
import * as src from '../engine/worker/sources.js';
import { card, homeCard } from './og.mjs';
import { newKeys } from '../engine/worker/push.js';
import * as x402 from '../engine/worker/x402.js';
import worker from '../engine/worker/index.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT) || 3560;
const HOST = process.env.HOST || '127.0.0.1';
const SITE = (process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DIST = join(ROOT, 'web', 'dist');
const DATA = process.env.DATA_DIR || join(ROOT, 'data');
await mkdir(DATA, { recursive: true });
const DB = openD1(join(DATA, 'signs.sqlite'), join(ROOT, 'engine', 'migrations'), extra.SCHEMA);

// The engine's own features switch themselves on when their key, wallet or token is set in .env.
// The signing seed is made here on first start and stays on this machine; it is never printed.
if (!process.env.PQ_SEED) {
  const f = join(DATA, 'pq-seed');
  if (!existsSync(f)) await writeFile(f, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  process.env.PQ_SEED = (await readFile(f, 'utf8')).trim();
}
// The key pair that signs browser notifications, made the same way. Replacing it would disconnect every browser.
const pushFile = join(DATA, 'push-keys.json');
if (!existsSync(pushFile)) await writeFile(pushFile, JSON.stringify(newKeys()), { mode: 0o600, flag: 'wx' });
const PUSH_KEYS = JSON.parse(await readFile(pushFile, 'utf8'));
const KEYS = ['GITHUB_TOKEN', 'RPC_URL', 'PQ_SEED', 'OFFROUTER_KEY', 'ENCLAUS_KEY', 'HEY', 'TG_TOKEN', 'TG_HOOK_SECRET', 'TG_BOT', 'ANCHOR_KEY', 'ANCHOR_CONTRACT', 'SIGNS_CONTRACT', 'PAY_TO', 'X402_FACILITATOR', 'TIER_TOKEN', 'TIER_DECIMALS', 'TIER_HOLDER_MIN', 'TIER_PRO_MIN', 'PARTNERS', 'REWARD_FIRST', 'REWARD_WEEKLY_CAP', 'REWARD_POOL', 'CUP'];
const env = {
  ...Object.fromEntries(KEYS.filter((k) => process.env[k]).map((k) => [k, process.env[k]])), DB, PUSH_KEYS, SEND: sendHook, PROBE: probe,
  ASSETS: { fetch: async (r) => { const f = join(DIST, 'finder.html'); return new URL(r.url).pathname === '/finder' && existsSync(f) ? new Response(await readFile(f)) : new Response('not found', { status: 404 }); } },
  VISITOR_RL: limiter(Number(process.env.RATE_PER_MINUTE) || 60),
};
// Pages of this site read several endpoints at once; the 180 a minute ceiling still counts them.
const OWN = { ...env, VISITOR_RL: { limit: async () => ({ success: true }) } };
const FEATURES = { push: true, ask: !!env.OFFROUTER_KEY, anchor: !!(env.ANCHOR_KEY && env.ANCHOR_CONTRACT), x402: !!env.PAY_TO, telegram: !!(env.TG_TOKEN && env.TG_HOOK_SECRET && env.TG_BOT), email: false, enclaus: !!env.ENCLAUS_KEY, holders: !!env.TIER_TOKEN };
const TRUSTED = process.env.TRUST_PROXY === '1';
const marketRate = limiter(20), checkRate = limiter(25), extraRate = limiter(120), pageRate = limiter(90), cardRate = limiter(20), proofRate = limiter(10), engineRate = limiter(180), authRate = limiter(20), writeRate = limiter(20), eventRate = limiter(30);

function limiter(max) {
  let hits = new Map(), since = Date.now();
  return { limit: async ({ key }) => { if (Date.now() - since > 60e3) { hits = new Map(); since = Date.now(); } const n = (hits.get(key) ?? 0) + 1; hits.set(key, n); return { success: n <= max }; } };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json' };
const SECURITY = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://offrouter.org https://pccs.phala.network https://robinhood.drpc.org https://rpc.mainnet.chain.robinhood.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  ...(SITE.startsWith('https') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
};

function send(req, res, status, body, headers = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
  const h = { ...SECURITY, ...headers };
  if (buf.length > 1200 && /text|json|javascript|xml|svg/.test(h['content-type'] ?? '') && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) { buf = gzipSync(buf); h['content-encoding'] = 'gzip'; h.vary = 'accept-encoding'; }
  h['content-length'] = buf.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const json = (req, res, data, status = 200, age = 30) => send(req, res, status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': `public, max-age=${age}` });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const memo = new Map();
async function cached(key, ms, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.v;
  const v = await fn(); memo.set(key, { at: Date.now(), v });
  if (memo.size > 400) memo.delete(memo.keys().next().value);
  return v;
}

async function tokenAnswer(q) {
  const r = await worker.fetch(new Request(`http://localhost/v1/tokens/${encodeURIComponent(q)}`), { ...env, VISITOR_RL: null });
  return { status: r.status, body: await r.json() };
}

const KINDS = { proposed: 'Pull request', registry: 'BitGo registry', ofc: 'Off-chain registry', oracle: 'Price feed', approved: 'Trading list', trading_contract: 'Trading contract', listing: 'Robinhood app', contract: 'Contract change', lock: 'Token lock', check: 'Contract check' };

/** The answer in one sentence. Only counts and dates that are in the record. */
export function verdict(a, track) {
  const s = a.token?.symbol ?? a.feed?.ticker ?? a.watched?.symbol, t = track.tokens.find((x) => x.address === a.token?.address?.toLowerCase());
  if (t?.listed_at) return `${s} reached the Robinhood app ${t.days_to_listing} days after it entered BitGo's registry.`;
  if (t) return `${s} has been in BitGo's registry for ${t.days_since_registry} days and is not in the Robinhood app. ${track.listed} of ${track.total} tokens like it got listed.`;
  if (a.token?.kind === 'stock') return a.feed ? `${s} is a Robinhood stock token with a Chainlink price feed.` : `${s} is a Robinhood stock token. It has no Chainlink price feed yet.`;
  if (a.token?.kind === 'stable') return `${s} is a stablecoin in BitGo's registry.`;
  if (a.watched) return `${s} is not in BitGo's registry. Its contract is watched for changes.`;
  if (a.feed) return `${s} has a Chainlink price feed but no entry in BitGo's registry.`;
  return `${s} is not in BitGo's registry.`;
}

/** What the answer means for the reader, and what is still worth watching. Counts come from the record. */
export function nextFor(a, t, track, onList) {
  const led = track.tokens.filter((x) => x.listed_at && x.approved_at && x.approved_at < x.listed_at).length;
  const both = led && led === track.listed ? `${led === 2 ? 'Both' : `All ${led}`} listed tokens joined that list before the app` : null;
  if (t?.listed_at) return 'The listing path is complete. What can still change is its contract and its locked tokens.';
  if (t) return onList ? `It is on the trading list. ${both ? both + ', but that is a small sample, not a rule.' : 'The app is the step still missing.'}` : `Not on the trading list yet. ${both ? both + ', so that is the step to watch. It is a small sample, not a rule.' : ''}`.trim();
  if (a.token?.kind === 'stock') return 'Robinhood issues stock tokens itself, so there is no listing to wait for. What can still change is the contract: owner, pause switch and code.';
  if (a.token?.kind === 'stable') return 'Stablecoins are left out of the listing count.';
  return "The listing path we follow starts with BitGo's registry. Anyone can reuse a ticker, so compare the contract address.";
}

/** Tokens outside the registry still have lock records; they are matched by contract address, or by ticker with a warning. */
async function outside(q) {
  const isAddr = /^0x[0-9a-f]{40}$/i.test(q);
  const rows = (await DB.prepare(`SELECT id, token, symbol, unlock_at, withdrawn FROM locks WHERE ${isAddr ? 'token = ?' : 'upper(symbol) = ?'} ORDER BY id DESC LIMIT 60`).bind(isAddr ? q.toLowerCase() : q.toUpperCase()).all()).results;
  if (!rows.length) return null;
  const tokens = [...new Set(rows.map((r) => r.token))];
  return { tokens, locks: rows.map((r) => ({ id: r.id, token: r.token, symbol: r.symbol, unlock_at: new Date(r.unlock_at * 1000).toISOString(), withdrawn: !!r.withdrawn, proof: `https://hoodlock.tech/proof/lock/${r.id}` })) };
}

async function lookup(q) {
  // BitGo's own name for a token can differ from its ticker on the chain (hoodeth:anth is ANT).
  const named = /^[a-z0-9.]+$/i.test(q) && (await DB.prepare('SELECT symbol FROM tokens WHERE key = ? AND upper(symbol) <> ?').bind(`hoodeth:${q.toLowerCase()}`, q.toUpperCase()).first());
  if (named) q = named.symbol;
  const [{ status, body }, track] = await Promise.all([tokenAnswer(q), cached('track', 60e3, () => extra.track(DB))]);
  if (status !== 200) {
    const o = await outside(q);
    const name = q.startsWith('0x') ? 'This contract' : q.toUpperCase();
    if (!o) return { status: 404, body: { error: 'not_found', query: q, sentence: `No public sign of ${q.startsWith('0x') ? 'this contract' : name} in any source we read.` } };
    const many = o.tokens.length > 1;
    return { status: 200, body: { query: q, outside_registry: true, symbol: o.locks[0].symbol, sentence: many ? `${o.tokens.length} different contracts use the ticker ${name}. None is in BitGo's registry. Search by address to be sure.` : `${o.locks[0].symbol || name} is not in BitGo's registry. It has ${o.locks.length} lock record${o.locks.length === 1 ? '' : 's'}.`, address: many ? null : o.tokens[0], signs: [], locks: o.locks, steps: [], next: nextFor({}, null, track, false), base_rate: { listed: track.listed, total: track.total } } };
  }
  const t = track.tokens.find((x) => x.address === body.token?.address?.toLowerCase());
  const first = (k) => body.signs.find((s) => s.kind === k);
  const held = body.token ? (await DB.prepare('SELECT held, seen_at FROM mm_state WHERE token_key = ?').bind(body.token.key).first()) : null;
  const appr = body.token ? (await DB.prepare('SELECT on_list FROM approved_state WHERE token_key = ?').bind(body.token.key).first()) : null;
  const stock = body.token?.kind === 'stock';
  const step = (id, label, sign, extraDone, why) => ({ id, label, why, done: !!(sign || extraDone), at: sign?.at ?? null, url: sign?.source_url ?? extraDone?.url ?? null, note: extraDone?.note ?? null });
  const addr = body.token?.address, mm = '0x51c72848c68a965f66fa7a88855f9f7784502a7f';
  const steps = [
    step('registry', "In BitGo's registry", first('registry'), null, "BitGo, a large custodian, lists it in its public code."),
    step('oracle', 'Chainlink price feed', first('oracle'), body.feed && { url: `https://data.chain.link/feeds/robinhood/mainnet/${body.feed.proxy}`, note: 'Already there when we started' }, 'Chainlink publishes a price for it on Robinhood Chain.'),
    step('approved', 'On the trading list', first('approved'), appr?.on_list && { url: `https://robinhoodchain.blockscout.com/address/${mm}?tab=read_contract`, note: 'Already there when we started' }, 'A busy trading contract, labelled Wintermute according to The Block, is approved to trade it.' + (held?.held ? ' It holds some now.' : '')),
    ...(stock ? [] : [step('listing', 'In the Robinhood app', first('listing'), null, 'Robinhood lists it as tradable.')]),
  ];
  const locks = addr ? (await outside(addr))?.locks ?? [] : [];
  const prices = addr && body.token.kind === 'token' ? await extra.priceSeries(DB, addr) : [];
  return { status: 200, body: { query: q, symbol: body.token?.symbol ?? body.feed?.ticker ?? body.watched?.symbol, name: body.token?.name?.replace(/ • Robinhood$/, '') ?? body.watched?.name ?? null, kind: body.token?.kind ?? null, address: addr ?? body.watched?.address ?? null,
    sentence: verdict(body, track), next: nextFor(body, t, track, !!(appr?.on_list || first('approved'))), steps, signs: body.signs.map((s) => ({ id: s.id, kind: s.kind, label: KINDS[s.kind] ?? s.kind, at: s.at, note: s.note, url: s.source_url })), locks, track: t ?? null, prices, base_rate: { listed: track.listed, total: track.total } } };
}

const QUERY = /^(0x[0-9a-fA-F]{40}|\$?[A-Za-z0-9.]{1,24})$/;
const EVENTS = new Set(['visit', 'aha_action', 'result_shown', 'share_click', 'return_visit']);
const readBody = async (req, max = 65536) => { const parts = []; let n = 0; for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error('too large'), { status: 413 }); parts.push(c); } return Buffer.concat(parts); };

async function api(req, res, url, ip) {
  const p = url.pathname;
  if (p === '/api/e' && req.method === 'POST') {
    if (!(await eventRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited' }, 429, 0);
    const name = JSON.parse((await readBody(req, 200)).toString() || '{}').name;
    if (!EVENTS.has(name)) return json(req, res, { error: 'bad_event' }, 400, 0);
    await DB.prepare('INSERT INTO events (day, name, n) VALUES (?, ?, 1) ON CONFLICT(day, name) DO UPDATE SET n = n + 1').bind(new Date().toISOString().slice(0, 10), name).run();
    return send(req, res, 204, '');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(req, res, { error: 'method_not_allowed' }, 405, 0);
  if (!(await extraRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited', hint: '120 requests a minute' }, 429, 0);
  if (p === '/api/market') {
    const q = (url.searchParams.get('t') ?? '').trim().replace(/^\$/, '');
    if (!QUERY.test(q)) return json(req, res, { error: 'bad_query' }, 400, 60);
    if (!(await marketRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited', hint: '20 a minute' }, 429, 0);
    return json(req, res, await market(q, { keep: (k, fn) => cached(k, 600e3, fn), mayCheck: async () => (await checkRate.limit({ key: 'all' })).success }), 200, 60);
  }
  if (p === '/api/features') return json(req, res, FEATURES);
  if (p === '/api/home') return json(req, res, await cached('home', 30e3, () => extra.home(DB)));
  if (p === '/api/track') return json(req, res, await cached('track', 60e3, () => extra.track(DB)), 200, 60);
  if (p === '/api/unlocks') { const d = Math.min(Math.max(Math.trunc(Number(url.searchParams.get('days'))) || 30, 1), 365); return json(req, res, await cached(`un${d}`, 60e3, () => extra.unlocks(DB, d)), 200, 60); }
  const m = /^\/api\/token\/([^/]{1,60})$/.exec(p);
  if (m) {
    const q = decodeURIComponent(m[1]).trim();
    if (!QUERY.test(q)) return json(req, res, { error: 'bad_query', sentence: 'Type a ticker like CASHCAT, or a contract address that starts with 0x.' }, 400, 60);
    const r = await cached(`t:${q.replace(/^\$/, '').toLowerCase()}`, 30e3, () => lookup(q.replace(/^\$/, '')));
    return json(req, res, r.body, r.status);
  }
  return json(req, res, { error: 'not_found' }, 404, 60);
}

async function page(req, res, file, { status = 200, title, description, image, path, fill = {} }) {
  let html = await cached(`f:${file}`, SITE.startsWith('https') ? 3600e3 : 0, () => readFile(join(DIST, file), 'utf8'));
  const meta = [['og:title', title], ['og:description', description], ['og:image', SITE + image], ['og:url', SITE + path], ['og:type', 'website']].map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`).join('');
  html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title><link rel="canonical" href="${esc(SITE + path)}">${meta}<meta name="twitter:card" content="summary_large_image">`)
    .replace(/<meta name="description"[^>]*>/, () => `<meta name="description" content="${esc(description)}">`);
  html = html.replaceAll('https://foreglow.cloud', SITE);
  // The main facts are in the page itself: no jump while data loads, and readable without scripts.
  for (const [id, text] of Object.entries(fill)) html = html.replace(new RegExp(`(<(\\w+)[^>]*id="${id}"[^>]*>)[^<]*(</\\2>)`), (_, a, tag, b) => a + esc(text) + b);
  send(req, res, status, html, { 'content-type': TYPES['.html'], 'cache-control': 'public, max-age=60' });
}

const recordText = (t) => ({ count: `${t.listed} of ${t.total} got listed`, lead: `${t.total} project tokens entered BitGo's registry on Robinhood Chain. ${t.listed} reached the Robinhood app.${t.priced > 2 ? ` ${t.below_registry_price === t.priced ? `All ${t.priced}` : `${t.below_registry_price} of the ${t.priced}`} still trading are below their registry-day price.` : ''}` });
const PAGES = {
  '/': ['index.html', 'Foreglow: public signs before a Robinhood listing', 'Some public records show up before a Robinhood listing. Look up any Robinhood Chain token and see which ones it has, each with its proof. Free, no wallet.'],
  '/record': ['record.html', 'The record | Foreglow', 'How often a registry entry became a Robinhood listing, what the price did, the newest signs, and the next token unlocks.'],
  '/signs': ['signs.html', "Every sign | Foreglow", "Every public sign on Robinhood Chain, newest first: BitGo pull requests, registry entries, price feeds, app listings, contract changes and locks, each with its proof."],
  '/seal': ['seal.html', "Seal a sign | Foreglow", "Found a sign first? Seal it. Only a hash leaves your browser; reveal it later and prove when you knew."],
  '/quantum': ['quantum.html', "How seals are signed | Foreglow", "How seals and records are hashed, signed with ML-DSA-65 and SLH-DSA, and checked in your own browser."],
  '/private': ['private.html', "Private ask and swap | Foreglow", "Ask about any token with the question encrypted in your browser, and swap with the order hidden until it fills."],
  '/alerts': ['alerts.html', "Alerts and API | Foreglow", "Get the next sign as a browser notification, by webhook, Atom feed, MCP or JSON."],
  '/account': ['account.html', "Your account | Foreglow", "Sign in with a wallet signature: full history, watchlist, alerts, API keys and seals. No gas, no email."],
  '/contracts': ['contracts.html', "Contract watch | Foreglow", "Watch any token contract on Robinhood Chain: owner, pause switch and code, read every 15 minutes."],
  '/week': ['week.html', "Listing watch | Foreglow", "What moved on the listing path this week on Robinhood Chain."],
  '/docs': ['docs.html', "Docs | Foreglow", "The free JSON API, sign-in, alerts, MCP server, seals and sources of Foreglow."],
  '/holders': ['holders.html', "Levels and contest | Foreglow", "What each account level opens, and how the first-find contest works."],
  '/status': ['status.html', "Source status | Foreglow", "When each public source was last read, and what is not switched on yet."],
  '/about': ['about.html', "About and method | Foreglow", "What counts as a sign, how each date is read, what we do not know, and how to reach Foreglow."],
  '/privacy': ['privacy.html', "Privacy | Foreglow", "What Foreglow stores, for how long, and what it never asks for."],
  '/terms': ['terms.html', "Terms | Foreglow", "The rules for using Foreglow, in plain words."],
  '/roadmap': ['roadmap.html', "Roadmap | Foreglow", "What runs today, what waits for a key or a contract, and what comes after."],
};

/** The part of an address one visitor controls: all of an IPv4 address, the first 64 bits of an IPv6 one, written in full. */
export function netOf(addr) {
  if (!addr.includes(':')) return addr;
  if (/^::ffff:\d+\./i.test(addr)) return addr.slice(7);
  const [a, b = ''] = addr.toLowerCase().split('%')[0].split('::'), l = a ? a.split(':') : [], r = b ? b.split(':') : [];
  return (addr.includes('::') ? [...l, ...Array(Math.max(0, 8 - l.length - r.length)).fill('0'), ...r] : l).slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}

/** Sources with no good read for three hours. One that waits for a key is not counted. */
async function staleSources() {
  const rows = (await DB.prepare("SELECT k, v FROM meta WHERE k LIKE 'src:%'").all()).results;
  return rows.map((r) => [r.k.slice(4), JSON.parse(r.v)]).filter(([, v]) => !v.last?.skipped && !(Date.now() - Date.parse(v.ok_at) < 3 * 3600e3)).map(([n]) => n);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const addr = (process.env.TRUST_PROXY === '1' && req.headers['x-real-ip']) || req.socket.remoteAddress || 'unknown', ip = netOf(addr);
  if (p === '/health') {
    const last = (await DB.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first())?.v ?? null;
    const age = last ? Math.round((Date.now() - Date.parse(last)) / 1000) : null;
    const stale = await staleSources(), ok = age != null && age < 2700 && !stale.length;
    return json(req, res, { ok, last_poll: last, age_seconds: age, stale_sources: stale, ...(TRUSTED ? {} : { jobs }) }, ok ? 200 : 503, 0);
  }
  if (p.startsWith('/api/')) return api(req, res, url, ip);
  if (p === '/token') { res.writeHead(302, { ...SECURITY, location: '/holders' }); return res.end(); }
  if (p === '/x402' && !FEATURES.x402) return json(req, res, { x402Version: 2, open: false, note: 'Paid calls open once a receiving wallet is set; nothing can be paid now. The /v1 API is free.', resources: x402.index(env).resources.map(({ accepts, ...r }) => ({ ...r, currency: 'USDG on Robinhood Chain' })) });
  if (p.startsWith('/x402/')) { if (!FEATURES.x402) return json(req, res, { error: 'not_open', note: 'Paid calls open once a receiving wallet is set. The free API is at /v1.' }, 503, 60); }
  if (p === '/v1' || p.startsWith('/v1/') || p === '/mcp' || p === '/feed.xml' || p.startsWith('/x402') || p.startsWith('/finder/') || p.startsWith('/.well-known/foreglow')) {
    const heavy = /^\/v1\/(anchors\/\d+|signs\/\d+\/proof)$/.test(p);
    if (heavy && !(await proofRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited', hint: '10 proofs a minute' }, 429, 0);
    // Everyone has a ceiling, signed in or not; the engine's own visitor and account limits sit below it.
    if (!(await engineRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited', hint: '180 requests a minute' }, 429, 0);
    const auth = p.startsWith('/v1/auth/');
    if (auth && !(await authRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited', hint: 'Wait a minute, then sign in again.' }, 429, 0);
    if (auth && req.method === 'POST' && req.headers.origin && req.headers.origin !== new URL(SITE).origin) return json(req, res, { error: 'wrong_origin' }, 403, 0);
    if (req.method === 'POST' && /^\/v1\/(reveal|seal|contracts|watch|push|push\/test)$/.test(p) && !(await writeRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited', hint: '20 a minute' }, 429, 0);
    const shared = req.method === 'GET' && (heavy || p === '/v1/head');
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (!/^(host|connection|content-length|cf-connecting-ip|transfer-encoding|accept-encoding)$/.test(k) && typeof v === 'string') headers.set(k, v);
    headers.set('cf-connecting-ip', ip);
    if (shared) for (const k of ['cookie', 'authorization', 'x-api-key']) headers.delete(k); // one answer for everyone
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
    if (p === '/mcp' && body) { const m = JSON.parse(body.toString() || 'null'); if (Array.isArray(m) && m.length > 5) return json(req, res, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'At most 5 calls in one batch' } }, 400, 0); if (Array.isArray(m)) for (let i = 1; i < m.length; i++) await env.VISITOR_RL.limit({ key: ip }); }
    // The engine sees the public address of the site, because wallet sign-in signs that name.
    const run = async () => { const r = await worker.fetch(new Request(SITE + req.url, { method: req.method, headers, body }), req.headers['sec-fetch-site'] === 'same-origin' ? OWN : env); const out = {}; r.headers.forEach((v, k) => { if (k !== 'content-length' && k !== 'set-cookie') out[k] = v; }); const c = r.headers.getSetCookie(); if (c.length) out['set-cookie'] = c;
      const kind = r.headers.get('content-type') ?? ''; return { status: r.status, out, body: /text|json|xml/.test(kind) ? (await r.text()).replaceAll('https://foreglow.cloud', SITE) : r.body }; };
    const a = shared ? await cached(`h:${p}`, heavy ? 300e3 : 5e3, async () => { const x = await run(); if (x.status !== 200) throw { answer: x }; return x; }).catch((e) => { if (e?.answer) return e.answer; throw e; }) : await run();
    if (a.body && typeof a.body !== 'string') { res.writeHead(a.status, { ...SECURITY, ...a.out }); for await (const x of a.body) res.write(x); return res.end(); }
    return send(req, res, a.status, a.body ?? '', a.out);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(req, res, { error: 'method_not_allowed' }, 405, 0);
  if (p === '/robots.txt') return send(req, res, 200, `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${SITE}/sitemap.xml\n`, { 'content-type': TYPES['.txt'] });
  if (p === '/.well-known/security.txt') return send(req, res, 200, `Contact: https://github.com/foreglowrh/foreglow/security\nContact: https://x.com/foreglowcloud\nExpires: 2027-12-01T00:00:00.000Z\nPolicy: https://github.com/foreglowrh/foreglow/blob/main/SECURITY.md\nPreferred-Languages: en, id\nCanonical: ${SITE}/.well-known/security.txt\n`, { 'content-type': TYPES['.txt'] });
  if (p === '/llms.txt') return send(req, res, 200, `# Foreglow\n\n> Public records that can appear before a Robinhood listing, for tokens on Robinhood Chain. Each record links to its proof. Records, not predictions.\n\n${Object.entries(PAGES).map(([u, [, t, d]]) => `- [${t.replace(' | Foreglow', '')}](${SITE}${u}): ${d}`).join('\n')}\n\n## Data\n\n- [JSON API](${SITE}/v1): free, documented at ${SITE}/docs\n- [One token](${SITE}/v1/tokens/CASHCAT)\n- [Atom feed](${SITE}/feed.xml)\n- MCP server: ${SITE}/mcp\n`, { 'content-type': TYPES['.txt'] });
  if (p === '/sitemap.xml') {
    const t = await cached('track', 60e3, () => extra.track(DB));
    return send(req, res, 200, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[...Object.keys(PAGES), ...t.tokens.map((x) => `/t/${x.symbol}`)].map((u) => `<url><loc>${esc(SITE + u)}</loc></url>`).join('')}</urlset>`, { 'content-type': TYPES['.xml'] });
  }
  const og = /^\/og\/([A-Za-z0-9.]{1,60})\.png$/.exec(p);
  if (og) {
    if (!(await cardRate.limit({ key: ip })).success) return json(req, res, { error: 'rate_limited' }, 429, 0);
    const name = og[1].toLowerCase();
    // A card is only drawn for a token that exists; any other name gets the one home card.
    const found = name === 'home' ? null : await cached(`t:${name}`, 30e3, () => lookup(name)), key = found?.status === 200 ? name : 'home';
    const png = await cached(`og:${key}`, 600e3, async () => {
      if (key === 'home') { const h = await extra.home(DB); return homeCard(h); }
      const r = found; return card({ big: r.body.symbol ?? name.slice(0, 10), line: r.body.sentence, steps: r.body.steps });
    });
    return send(req, res, 200, png, { 'content-type': 'image/png', 'cache-control': 'public, max-age=600' });
  }
  // Without the website folder the server is the API alone.
  if (!existsSync(join(DIST, 'index.html'))) return p === '/' ? json(req, res, { name: 'Foreglow API', start: '/v1', token: '/api/token/CASHCAT', mcp: '/mcp', website: 'https://foreglow.cloud' }) : json(req, res, { error: 'not_found' }, 404, 60);
  const t = /^\/t\/([^/]{1,60})\/?$/.exec(p);
  if (t) {
    if (!(await pageRate.limit({ key: ip })).success) return send(req, res, 429, 'Too many pages in a minute. Wait a moment and reload.', { 'content-type': TYPES['.txt'], 'retry-after': '60' });
    const q = decodeURIComponent(t[1]);
    const r = QUERY.test(q) ? await cached(`t:${q.replace(/^\$/, '').toLowerCase()}`, 30e3, () => lookup(q.replace(/^\$/, ''))) : { status: 404, body: { sentence: 'That is not a ticker or a contract address.' } };
    const label = r.body.symbol || (q.startsWith('0x') ? `${q.slice(0, 6)}…${q.slice(-4)}` : q.slice(0, 24));
    return page(req, res, 'token.html', { status: r.status, title: `${label}: public record | Foreglow`, description: r.body.sentence, image: r.status === 200 ? `/og/${encodeURIComponent(q.replace(/^\$/, ''))}.png` : '/og/home.png', path: `/t/${encodeURIComponent(q)}`, fill: { sym: label, name: [r.body.name, r.body.address].filter(Boolean).join('  ') || ' ', sentence: r.body.sentence } });
  }
  const pg = PAGES[p.replace(/\/$/, '') || '/'];
  if (pg) return page(req, res, pg[0], { title: pg[1], description: pg[2], image: '/og/home.png', path: p, fill: pg[0] === 'record.html' ? recordText(await cached('track', 60e3, () => extra.track(DB))) : {} });
  const file = normalize(join(DIST, decodeURIComponent(p)));
  if (file.startsWith(DIST + sep) && !file.endsWith('.html') && existsSync(file) && (await stat(file)).isFile()) {
    return send(req, res, 200, await readFile(file), { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': p.startsWith('/static/') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400' });
  }
  return page(req, res, '404.html', { status: 404, title: 'Nothing here | Foreglow', description: 'This page does not exist.', image: '/og/home.png', path: '/' });
}

const jobs = {};
async function job(name, fn) {
  if (jobs[name]?.running) return;
  jobs[name] = { ...jobs[name], running: true };
  try { const r = await fn(); jobs[name] = { running: false, ok_at: new Date().toISOString(), last: r ?? null }; } catch (e) { jobs[name] = { ...jobs[name], running: false, err_at: new Date().toISOString(), err: String(e.message).slice(0, 160) }; console.error(name, e.message); }
  memo.delete('home'); memo.delete('track');
}
const poll = () => job('poll', async () => { let w; await worker.scheduled({}, env, { waitUntil: (p) => { w = p; } }); const r = await w; const moved = await extra.classify(env); if (moved.length) r.classify = { error: null, moved }; return Object.fromEntries(Object.entries(r).filter(([, v]) => v?.error).map(([k, v]) => [k, v.error])); });

createServer((req, res) => {
  handle(req, res).catch((e) => {
    const status = e.status ?? (e instanceof URIError || e instanceof SyntaxError || e.code === 'ERR_INVALID_URL' ? 400 : 500);
    if (status === 500) console.error(req.method, req.url.split('?')[0], e.message);
    if (!res.headersSent) json(req, res, { error: status === 500 ? 'server_error' : 'bad_request' }, status, 0); else res.end();
  });
}).listen(PORT, HOST, () => console.log(`Foreglow on ${SITE}`));

if (process.env.NO_JOBS !== '1') {
  (async () => {
    await job('locks', () => extra.readLocks(env));
    await job('lock_history', () => extra.backfillLocks(env));
    // The history above ends at the chain's head, so the engine's own reader continues from the newest record.
    await job('lock_cursor', () => extra.syncCursor(env));
    // Signs that come from comparing two reads have no real date on the very first read, so they become the baseline.
    const first = !(await DB.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first()), began = new Date().toISOString();
    const last = await DB.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first();
    if (!last || Date.now() - Date.parse(last.v) > 10 * 60e3) await poll();
    if (first) await DB.prepare("UPDATE signs SET baseline = 1 WHERE kind IN ('oracle', 'contract', 'trading_contract') AND at >= ?").bind(began).run();
    const priced = await DB.prepare('SELECT MIN(read_at) AS at, COUNT(*) AS n FROM pools').first();
    if (!priced.n || Date.now() - Date.parse(priced.at) > 5 * 3600e3) await job('prices', () => extra.readPrices(env));
  })();
  setInterval(poll, 15 * 60e3);
  // The trading list is one cheap call, so it is read every minute. A new entry starts a full round, which sends the alerts.
  setInterval(() => job('approved', async () => { const r = await src.run(env, 'approved', src.approved); if (r?.first) await poll(); return r; }), 60e3);
  setInterval(() => job('locks', () => extra.readLocks(env)), 60 * 60e3);
  setInterval(() => job('prices', () => extra.readPrices(env)), 6 * 3600e3);
}
