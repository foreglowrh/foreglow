// What this site adds to the sign record: the full lock history, an unlock calendar, and a track record with prices.
import * as hoodlock from '../engine/worker/hoodlock.js';
import { multicall, multicallEach } from '../engine/worker/sources.js';
import { fetchRetry } from '../engine/worker/net.js';

const OFFICIAL = 'https://rpc.mainnet.chain.robinhood.com';
const GECKO = 'https://api.geckoterminal.com/api/v2/networks/robinhood';
const DAY = 86400e3;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => '0x' + n.toString(16);
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS locks (id INTEGER PRIMARY KEY, token TEXT NOT NULL, symbol TEXT NOT NULL, amount TEXT NOT NULL, decimals INTEGER NOT NULL, supply TEXT, unlock_at INTEGER NOT NULL, withdrawn INTEGER NOT NULL, read_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS locks_unlock ON locks (unlock_at);
CREATE TABLE IF NOT EXISTS prices (token TEXT NOT NULL, day INTEGER NOT NULL, close REAL NOT NULL, high REAL NOT NULL, PRIMARY KEY (token, day));
CREATE TABLE IF NOT EXISTS pools (token TEXT PRIMARY KEY, pool TEXT, name TEXT, reserve_usd REAL, read_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (day TEXT NOT NULL, name TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, name));`;

async function rpc(body) {
  for (let i = 0; ; i++) {
    const r = await fetchRetry(OFFICIAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { tries: 5, base: 600, timeout: 20000 });
    const j = await r.json().catch(() => null);
    if (j && !j.error) return j;
    if (i >= 3) throw new Error(`rpc ${j?.error?.message?.slice(0, 80) ?? r.status}`);
    await wait(700 * (i + 1));
  }
}
const call = async (method, params) => (await rpc({ jsonrpc: '2.0', id: 1, method, params })).result;

const setMeta = (db, k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind(k, v).run();
const getMeta = async (db, k) => (await db.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first())?.v ?? null;

/** Every lock, burn and vesting record since deployment, read from event logs in 100k-block windows. Resumable. */
export async function backfillLocks(env, { width = 100000, parallel = 3, log = () => {} } = {}) {
  const db = env.DB;
  const T = hoodlock.TYPES, contracts = Object.values(T).map((t) => t.contract), topics = Object.values(T).map((t) => t.event);
  const head = parseInt(await call('eth_blockNumber', []), 16);
  let from = Number(await getMeta(db, 'locks_backfill')) || Math.min(...Object.values(T).map((t) => t.deploy));
  const registry = new Map((await db.prepare('SELECT key, symbol, lower(address) AS address, decimals FROM tokens').all()).results.map((t) => [t.address, t]));
  const info = new Map();
  let added = 0;
  while (from <= head) {
    const spans = [];
    for (let i = 0; i < parallel && from <= head; i++, from += width) spans.push([from, Math.min(from + width - 1, head)]);
    const logs = (await Promise.all(spans.map(([a, b]) => call('eth_getLogs', [{ address: contracts, topics: [topics], fromBlock: hex(a), toBlock: hex(b) }])))).flat();
    if (logs.length) {
      const addrOf = (l) => { const t = Object.values(T).find((x) => x.event === l.topics[0]); return '0x' + l.topics[t.tokenTopic].slice(-40).toLowerCase(); };
      const unknown = [...new Set(logs.map(addrOf))].filter((a) => !registry.has(a) && !info.has(a));
      for (const [a, v] of await describe(unknown)) info.set(a, v);
      const blocks = [...new Set(logs.map((l) => l.blockNumber))], at = new Map();
      for (let i = 0; i < blocks.length; i += 20) {
        const res = await Promise.all(blocks.slice(i, i + 20).map((b) => call('eth_getBlockByNumber', [b, false])));
        for (const b of res) at.set(b.number, new Date(parseInt(b.timestamp, 16) * 1000).toISOString());
      }
      const rows = logs.map((l) => hoodlock.toSign(l, registry, at.get(l.blockNumber), info)).filter(Boolean);
      await db.batch(rows.map((s) => db.prepare('INSERT OR IGNORE INTO signs (kind, token_key, ticker, at, source_url, ref, note, uniq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(s.kind, s.token_key, s.ticker, s.at, s.source_url, s.ref, s.note, s.uniq)));
      added += rows.length;
    }
    await setMeta(db, 'locks_backfill', String(Math.min(from, head + 1)));
    log(`${Math.min(from, head)}/${head} +${added}`);
  }
  return { added, head };
}

/** Hands the finished history over to the engine's own 15-minute reader: next record id and a block before it. */
export async function syncCursor(env) {
  const db = env.DB, done = Number(await getMeta(db, 'locks_backfill'));
  if (!done) return null;
  const state = {};
  for (const [type, t] of Object.entries(hoodlock.TYPES)) {
    const max = (await db.prepare("SELECT MAX(CAST(SUBSTR(uniq, ?) AS INTEGER)) AS id FROM signs WHERE kind = 'lock' AND uniq LIKE ?").bind(type.length + 2, type + ':%').first())?.id;
    state[type] = max == null ? { next: 0, lo: t.deploy } : { next: max + 1, lo: done - 1 };
  }
  await setMeta(db, 'hoodlock:all', JSON.stringify(state));
  return state;
}

const abiText = (h) => { try { const b = Buffer.from(h.slice(2), 'hex'), n = Number(BigInt('0x' + b.subarray(32, 64).toString('hex'))); return b.subarray(64, 64 + Math.min(n, 200)).toString('utf8').trim(); } catch { return ''; } };
/** The registry does not say which entries are stock tokens. The contract does: Robinhood's own are named "… • Robinhood Token". */
export async function classify(env) {
  const db = env.DB, rows = (await db.prepare("SELECT key, symbol, address FROM tokens WHERE kind = 'token'").all()).results;
  const r = await multicall(rows.flatMap((t) => [{ to: t.address, data: '0x06fdde03' }, { to: t.address, data: '0x95d89b41' }]), 'latest');
  const moved = [];
  for (const [i, t] of rows.entries()) {
    const name = abiText(r[2 * i] ?? ''), symbol = abiText(r[2 * i + 1] ?? '');
    if (!/• Robinhood Token$/.test(name)) continue;
    await db.prepare("UPDATE tokens SET kind = 'stock', symbol = ?, name = ? WHERE key = ?").bind(/^[A-Z0-9.]{1,12}$/.test(symbol) ? symbol : t.symbol, name.replace(/ • Robinhood Token$/, ''), t.key).run();
    moved.push(t.key);
  }
  return moved;
}

async function describe(addresses) {
  const out = new Map();
  for (let i = 0; i < addresses.length; i += 60) {
    const part = addresses.slice(i, i + 60);
    const r = await multicallEach(part.flatMap((to) => [{ to, data: '0x95d89b41' }, { to, data: '0x313ce567' }, { to, data: '0x18160ddd' }]), 'latest');
    part.forEach((a, j) => {
      const d = r[j * 3 + 1] ? Number(BigInt(r[j * 3 + 1].slice(0, 66))) : 18;
      out.set(a, { symbol: hoodlock.symbolOf(r[j * 3]), decimals: d <= 36 ? d : 18, supply: r[j * 3 + 2] ? BigInt(r[j * 3 + 2].slice(0, 66)).toString() : null });
    });
  }
  return out;
}

/** The current state of every lock record: owner, token, amount, unlock time, withdrawn. */
export async function readLocks(env) {
  const db = env.DB, t = hoodlock.TYPES.lock;
  const total = Number(BigInt(await call('eth_call', [{ to: t.contract, data: t.total }, 'latest'])));
  const rows = [];
  for (let i = 0; i < total; i += 150) {
    const ids = Array.from({ length: Math.min(150, total - i) }, (_, j) => i + j);
    const r = await multicall(ids.map((id) => ({ to: t.contract, data: t.get + word(id) })), 'latest');
    ids.forEach((id, j) => { const w = r[j]?.slice(2).match(/.{64}/g); if (w?.length >= 5) rows.push({ id, token: '0x' + w[1].slice(24).toLowerCase(), amount: BigInt('0x' + w[2]).toString(), unlock: Number(BigInt('0x' + w[3])), withdrawn: BigInt('0x' + w[4]) === 0n ? 0 : 1 }); });
  }
  const info = await describe([...new Set(rows.map((r) => r.token))]);
  const now = new Date().toISOString();
  await db.batch(rows.map((r) => { const m = info.get(r.token) ?? { symbol: '', decimals: 18, supply: null };
    return db.prepare('INSERT OR REPLACE INTO locks (id, token, symbol, amount, decimals, supply, unlock_at, withdrawn, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(r.id, r.token, m.symbol, r.amount, m.decimals, m.supply, Math.min(r.unlock, 253402300799), r.withdrawn, now); }));
  return { total, read: rows.length };
}

const pctOf = (amount, supply) => { try { const s = BigInt(supply); return s > 0n ? Number(BigInt(amount) * 1000000n / s) / 10000 : null; } catch { return null; } };

export async function unlocks(db, days = 30, now = Date.now()) {
  const from = Math.floor(now / 1000), to = from + days * 86400;
  const rows = (await db.prepare('SELECT * FROM locks WHERE withdrawn = 0 AND unlock_at BETWEEN ? AND ? ORDER BY unlock_at LIMIT 300').bind(from, to).all()).results;
  const read = await db.prepare('SELECT MAX(read_at) AS at, COUNT(*) AS n FROM locks').first();
  return { days, read_at: read?.at ?? null, locks_read: read?.n ?? 0, unlocks: rows.map((r) => ({
    id: r.id, symbol: r.symbol || null, token: r.token, amount: hoodlock.amount(BigInt(r.amount), r.decimals), percent_of_supply: pctOf(r.amount, r.supply),
    unlock_at: new Date(r.unlock_at * 1000).toISOString(), proof: `https://hoodlock.tech/proof/lock/${r.id}` })) };
}

/** Daily prices for the registry's project tokens, from the deepest pool GeckoTerminal lists. */
export async function readPrices(env, { gap = 7000 } = {}) {
  const db = env.DB;
  const tokens = (await db.prepare("SELECT symbol, lower(address) AS address, (SELECT MIN(at) FROM signs WHERE token_key = tokens.key AND kind = 'registry') AS since FROM tokens WHERE kind = 'token'").all()).results;
  let ok = 0; const errors = [];
  for (const t of tokens) {
    try {
      const get = async (path) => {
        // The free tier answers 429 for up to a minute once its limit is reached, so a refusal waits it out.
        for (let i = 0; ; i++) {
          await wait(gap);
          const r = await fetch(`${GECKO}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) }).catch(() => null);
          if (r?.ok) return r.json();
          if (i >= 3 || (r && r.status !== 429 && r.status < 500)) throw new Error(`gecko ${r?.status ?? 'unreachable'}`);
          await wait(25000);
        }
      };
      const pools = (await get(`/tokens/${t.address}/pools`)).data ?? [];
      // The most traded pool of the day: a large reserve alone can belong to a pool nobody trades in.
      const vol = (p) => Number(p.attributes.volume_usd?.h24) || 0;
      const best = pools.sort((a, b) => vol(b) - vol(a) || Number(b.attributes.reserve_in_usd) - Number(a.attributes.reserve_in_usd))[0];
      if (best) await db.prepare('DELETE FROM prices WHERE token = ? AND NOT EXISTS (SELECT 1 FROM pools WHERE token = ? AND pool = ?)').bind(t.address, t.address, best.attributes.address).run();
      await db.prepare('INSERT OR REPLACE INTO pools VALUES (?, ?, ?, ?, ?)').bind(t.address, best?.attributes.address ?? null, best?.attributes.name ?? null, best ? Number(best.attributes.reserve_in_usd) : null, new Date().toISOString()).run();
      if (!best) continue;
      const candles = async (p) => ((await get(`/pools/${p.attributes.address}/ohlcv/day?limit=365&token=${t.address}`)).data?.attributes?.ohlcv_list ?? []).filter((c) => c[4] > 0);
      const list = await candles(best), save = (rows, how) => db.batch(rows.map((c) => db.prepare(`INSERT OR ${how} INTO prices VALUES (?, ?, ?, ?)`).bind(t.address, c[0], c[4], c[2])));
      await save(list, 'REPLACE');
      // Today's busiest pool can be younger than the registry entry. Older pools then supply only the days before it.
      let from = Math.min(...list.map((c) => c[0])); const want = t.since ? dayOf(t.since) : Infinity;
      for (const p of pools.filter((x) => x !== best && Date.parse(x.attributes.pool_created_at) / 1000 < from).sort((a, b) => Number(b.attributes.reserve_in_usd) - Number(a.attributes.reserve_in_usd)).slice(0, 3)) {
        if (from <= want) break;
        const older = (await candles(p)).filter((c) => c[0] < from);
        if (older.length) { await save(older, 'IGNORE'); from = Math.min(...older.map((c) => c[0])); }
      }
      ok++;
    } catch (e) { errors.push(`${t.symbol}: ${e.message}`); }
  }
  return { tokens: tokens.length, ok, errors: errors.slice(0, 3) };
}

const dayOf = (iso) => Math.floor(Date.parse(iso) / DAY) * 86400;
/** Close of the day an event fell on; the next traded day within a week when that day has no trade. */
export function closeOn(prices, iso) {
  const d = dayOf(iso), hit = prices.find((p) => p.day >= d);
  return hit && hit.day - d <= 7 * 86400 ? hit : null;
}

export async function track(db, now = Date.now()) {
  const tokens = (await db.prepare(`SELECT t.key, t.symbol, t.name, lower(t.address) AS address,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'proposed') AS proposed_at,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'registry') AS registry_at,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'listing') AS listed_at,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'trading_contract') AS trading_at,
      (SELECT held FROM mm_state WHERE token_key = t.key) AS held,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'approved') AS approved_at,
      (SELECT on_list FROM approved_state WHERE token_key = t.key) AS on_list,
      EXISTS (SELECT 1 FROM feeds f WHERE f.ticker = t.symbol AND f.asset_class = 'crypto') AS has_feed,
      p.reserve_usd, p.read_at AS price_read_at
    FROM tokens t LEFT JOIN pools p ON p.token = lower(t.address) WHERE t.kind = 'token' ORDER BY registry_at DESC, t.symbol`).all()).results;
  const out = [];
  for (const t of tokens) {
    const prices = (await db.prepare('SELECT day, close FROM prices WHERE token = ? ORDER BY day').bind(t.address).all()).results;
    const at = t.registry_at ? closeOn(prices, t.registry_at) : null, last = prices.at(-1) ?? null, list = t.listed_at ? closeOn(prices, t.listed_at) : null;
    const change = (a, b) => (a && b ? Math.round((b.close / a.close - 1) * 1000) / 10 : null);
    out.push({
      symbol: t.symbol, name: t.name, address: t.address, proposed_at: t.proposed_at, registry_at: t.registry_at, listed_at: t.listed_at,
      has_feed: !!t.has_feed, trading_contract: !!(t.held || t.trading_at), approved: !!(t.on_list || t.approved_at), approved_at: t.approved_at ?? null,
      days_since_registry: t.registry_at ? Math.floor((now - Date.parse(t.registry_at)) / DAY) : null,
      days_to_listing: t.listed_at && t.registry_at ? Math.round((Date.parse(t.listed_at) - Date.parse(t.registry_at)) / DAY * 10) / 10 : null,
      price: { registry_day: at?.close ?? null, listing_day: list?.close ?? null, last: last?.close ?? null, last_day: last ? new Date(last.day * 1000).toISOString().slice(0, 10) : null, stale: !!last && now / 1000 - last.day > 4 * 86400,
        change_since_registry: change(at, last), change_registry_to_listing: change(at, list), change_since_listing: change(list, last) },
      pool_usd: t.reserve_usd ?? null,
    });
  }
  const listed = out.filter((t) => t.listed_at).length;
  const moves = out.filter((t) => !t.price.stale).map((t) => t.price.change_since_registry).filter((x) => x != null).sort((a, b) => a - b);
  return { read_at: tokens.find((t) => t.price_read_at)?.price_read_at ?? null, total: out.length, listed, with_feed: out.filter((t) => t.has_feed).length, with_trading_contract: out.filter((t) => t.trading_contract).length, with_approved: out.filter((t) => t.approved).length,
    below_registry_price: moves.filter((x) => x < 0).length, priced: moves.length, tokens: out,
    note: 'Counts BitGo registry tokens on Robinhood Chain that are not stock tokens or stablecoins. A past record is not a prediction.' };
}

export async function priceSeries(db, address) {
  return (await db.prepare('SELECT day, close FROM prices WHERE token = ? ORDER BY day').bind(address.toLowerCase()).all()).results.map((r) => [r.day, r.close]);
}

/** Everything the first screen shows, in one answer. */
export async function home(db, now = Date.now()) {
  const t = await track(db, now);
  const from = new Date(Math.floor(now / DAY) * DAY - 28 * DAY).toISOString();
  const [latest, path, perDay, poll, top, un] = await Promise.all([
    db.prepare(`SELECT s.id, s.kind, s.at, s.note, s.source_url, CASE WHEN s.kind = 'lock' AND COALESCE(s.token_key, '') = '' THEN 1 ELSE 0 END AS unverified, COALESCE(k.symbol, NULLIF(s.ticker, ''), UPPER(SUBSTR(s.token_key, 9))) AS symbol FROM signs s LEFT JOIN tokens k ON k.key = s.token_key WHERE s.baseline = 0 ORDER BY s.at DESC, s.id DESC LIMIT 1`).first(),
    db.prepare(`SELECT s.id, s.kind, s.at, s.note, s.source_url, CASE WHEN s.kind = 'lock' AND COALESCE(s.token_key, '') = '' THEN 1 ELSE 0 END AS unverified, COALESCE(k.symbol, NULLIF(s.ticker, ''), UPPER(SUBSTR(s.token_key, 9))) AS symbol FROM signs s LEFT JOIN tokens k ON k.key = s.token_key WHERE s.baseline = 0 AND s.kind IN ('proposed', 'registry', 'ofc', 'oracle', 'approved', 'trading_contract', 'listing') ORDER BY s.at DESC, s.id DESC LIMIT 1`).first(),
    db.prepare('SELECT substr(at, 1, 10) AS day, COUNT(*) AS n FROM signs WHERE baseline = 0 AND at >= ? GROUP BY day').bind(from).all(),
    getMeta(db, 'last_poll'),
    db.prepare('SELECT MAX(id) AS id, COUNT(*) AS n FROM signs WHERE baseline = 0').first(),
    unlocks(db, 7, now),
  ]);
  const map = new Map(perDay.results.map((r) => [r.day, r.n]));
  const days = Array.from({ length: 29 }, (_, i) => { const d = new Date(Date.parse(from) + i * DAY).toISOString().slice(0, 10); return { day: d, n: map.get(d) ?? 0 }; });
  const stocks = (await db.prepare("SELECT symbol FROM tokens WHERE kind = 'stock' AND symbol IN ('NVDA','TSLA','AAPL','HOOD','AMZN','META','MSFT','GOOGL','AMD','COIN','PLTR','SPY','MSTR','NFLX','INTC','GME','QQQ','ORCL') ORDER BY symbol").all()).results.map((r) => r.symbol);
  return { read_at: poll, latest, total_signs: top.n, max_id: top.id, days, listed: t.listed, total: t.total, with_feed: t.with_feed, with_trading_contract: t.with_trading_contract, with_approved: t.with_approved, listing_days: t.tokens.map((x) => x.days_to_listing).filter((x) => x != null).sort((a, b) => a - b), latest_path: path ?? null,
    tokens: t.tokens.map(({ symbol, name, registry_at, listed_at, days_since_registry }) => ({ symbol, name, registry_at, listed_at, days_since_registry })), stocks,
    unlocks_7d: un.unlocks.length, next_unlock: un.unlocks[0] ?? null };
}
