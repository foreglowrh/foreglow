// Where a token trades and what an outside checker says about its contract. Read on request, kept ten minutes, never stored.
const DEX = 'https://api.dexscreener.com', GOPLUS = 'https://api.gopluslabs.io/api/v1/token_security/4663?contract_addresses=';
const ADDR = /^0x[0-9a-f]{40}$/;
const read = async (u) => { const r = await fetch(u, { headers: { accept: 'application/json', 'user-agent': 'foreglow' }, signal: AbortSignal.timeout(7000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const num = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const text = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, n);

/** One row per contract, from DEX Screener pairs on Robinhood Chain where it is the token being sold. */
export function byContract(pairs) {
  const out = new Map();
  for (const p of pairs ?? []) {
    const address = p?.baseToken?.address?.toLowerCase();
    if (p?.chainId !== 'robinhood' || !ADDR.test(address ?? '')) continue;
    const liq = num(p.liquidity?.usd) ?? 0, t = out.get(address) ?? { address, symbol: text(p.baseToken.symbol, 24), name: text(p.baseToken.name, 60), pools: 0, liquidity_usd: 0, volume_24h_usd: 0, buys_24h: 0, sells_24h: 0, top: -1 };
    t.pools++; t.liquidity_usd += liq; t.volume_24h_usd += num(p.volume?.h24) ?? 0; t.buys_24h += num(p.txns?.h24?.buys) ?? 0; t.sells_24h += num(p.txns?.h24?.sells) ?? 0;
    if (liq > t.top) Object.assign(t, { top: liq, price_usd: num(p.priceUsd), change_24h: num(p.priceChange?.h24), market_cap_usd: num(p.marketCap) ?? num(p.fdv), first_pool_at: p.pairCreatedAt ? new Date(p.pairCreatedAt).toISOString() : null, url: /^https:\/\/dexscreener\.com\//.test(p.url ?? '') ? p.url : null });
    out.set(address, t);
  }
  return [...out.values()].map(({ top, ...t }) => t).sort((a, b) => b.liquidity_usd - a.liquidity_usd);
}

/** GoPlus answers as plain facts. A field it did not return stays null, which means unknown, never safe. */
export function checksOf(r) {
  if (!r) return null;
  const flag = (k) => (r[k] === '1' ? true : r[k] === '0' ? false : null), tax = (k) => (num(r[k]) == null ? null : Math.round(num(r[k]) * 1000) / 10);
  const either = (...ks) => { const v = ks.map(flag); return v.includes(true) ? true : v.includes(null) ? null : false; };
  return { honeypot: flag('is_honeypot'), cannot_sell_all: flag('cannot_sell_all'), buy_tax_pct: tax('buy_tax'), sell_tax_pct: tax('sell_tax'), mintable: flag('is_mintable'), pausable: flag('transfer_pausable'), blacklist: flag('is_blacklisted'),
    owner_can_change_balances: flag('owner_change_balance'), hidden_owner: either('hidden_owner', 'can_take_back_ownership'), proxy: flag('is_proxy'), source_public: flag('is_open_source'), holders: num(r.holder_count) };
}

export async function market(q, { keep, mayCheck }) {
  const addr = ADDR.test(q.toLowerCase()) ? q.toLowerCase() : null;
  const pairs = await keep(`dx:${q.toLowerCase()}`, () => read(addr ? `${DEX}/token-pairs/v1/robinhood/${addr}` : `${DEX}/latest/dex/search?q=${encodeURIComponent(q)}`)).then((x) => ({ list: byContract(addr ? x : x.pairs) })).catch(() => ({ list: null }));
  if (!addr) return { query: q, read_at: new Date().toISOString(), contracts: pairs.list?.filter((t) => t.symbol.toUpperCase() === q.toUpperCase()).slice(0, 8) ?? null };
  const own = pairs.list?.find((t) => t.address === addr) ?? null;
  const [checks, same] = await Promise.all([
    keep(`gp:${addr}`, async () => { if (!(await mayCheck())) throw new Error('busy'); const j = await read(GOPLUS + addr); if (j.code !== 1) throw new Error('no answer'); return checksOf(Object.values(j.result ?? {})[0] && Object.keys(j.result)[0].toLowerCase() === addr ? Object.values(j.result)[0] : null); }).then((v) => ({ v })).catch(() => ({ failed: true })),
    own?.symbol && /^[A-Za-z0-9.]{1,24}$/.test(own.symbol) ? keep(`dx:${own.symbol.toLowerCase()}`, () => read(`${DEX}/latest/dex/search?q=${encodeURIComponent(own.symbol)}`)).then((x) => byContract(x.pairs).filter((t) => t.address !== addr && t.symbol.toUpperCase() === own.symbol.toUpperCase()).slice(0, 8)).catch(() => null) : null,
  ]);
  return { query: addr, read_at: new Date().toISOString(), market: own, market_failed: pairs.list === null, checks: checks.v ?? null, checks_failed: !!checks.failed, same_ticker: same };
}
