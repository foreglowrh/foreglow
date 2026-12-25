#!/usr/bin/env node
// Foreglow agent kit: a small client and command line over the public API. No dependencies. Node 18+ or any runtime with fetch.
//   node foreglow.mjs week | token CASHCAT | follow --kind registry,listing --json
const HOME = 'https://foreglow.cloud';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

export class Foreglow {
  constructor({ key, base = HOME, fetch: f = globalThis.fetch } = {}) { this.key = key; this.base = base.replace(/\/$/, ''); this.fetch = f; }
  async get(path, params = {}) {
    const u = new URL(this.base + path);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
    for (let i = 0; ; i++) {
      let r;
      try { r = await this.fetch(u, { headers: { accept: 'application/json', ...(this.key ? { authorization: `Bearer ${this.key}` } : {}) }, signal: AbortSignal.timeout(15000) }); } catch (e) { if (i === 2) throw e; }
      if (r?.ok) return r.json();
      if (r && ![408, 429, 500, 502, 503, 504].includes(r.status) || i === 2) { const b = await r.json().catch(() => ({})); throw Object.assign(new Error(b.hint || b.error || `HTTP ${r.status}`), { status: r.status }); }
      await sleep(1000 * 2 ** i);
    }
  }
  signs(o) { return this.get('/v1/signs', o); }
  token(id) { return this.get(`/v1/tokens/${encodeURIComponent(id)}`); }
  week(week) { return this.get('/v1/week', { week }); }
  proposals(state = 'open') { return this.get('/v1/proposals', { state }); }
  gaps() { return this.get('/v1/gaps'); }
  leads() { return this.get('/v1/leads', { view: 'summary' }); }
  status() { return this.get('/v1/status'); }
  unlocks(days = 30) { return this.get('/api/unlocks', { days }); }
  record() { return this.get('/api/track'); }
  /** Yields each new sign once, oldest first. Starts at the newest sign now, or after sinceId. */
  async *follow({ kind, symbol, sinceId, every = 60 } = {}) {
    let id = sinceId ?? Math.max(0, ...(await this.signs({ kind, symbol, limit: 25 })).signs.map((s) => s.id));
    for (;;) {
      let more = true;
      while (more) {
        const got = (await this.signs({ kind, symbol, since_id: id, limit: 25 })).signs.sort((a, b) => a.id - b.id);
        for (const s of got) { if (s.id > id) { id = s.id; yield s; } }
        more = got.length === 25;
      }
      await sleep(Math.max(15, every) * 1000);
    }
  }
}

const HELP = `foreglow <command> [--json] [--key KEY] [--base URL]
  signs    [--kind a,b] [--symbol X] [--limit N]   newest public signs
  token    <ticker or 0x address>                  every sign of one token
  week     [YYYY-Www]                              the listing path, one week
  prs                                              open BitGo pull requests
  gaps                                             stock tokens without a feed, feeds without a token
  unlocks  [days]                                  locks that open next
  record                                           which registry tokens got listed
  status                                           when each source was last read
  follow   [--kind a,b] [--symbol X]               print each new sign once
Set FOREGLOW_KEY for the full reach of your account. A sign is a public record, not a prediction.`;

async function main(argv) {
  const flag = {}, args = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--json') flag.json = true; else if (argv[i].startsWith('--')) flag[argv[i].slice(2)] = argv[++i]; else args.push(argv[i]);
  const [cmd, arg] = args, f = new Foreglow({ key: flag.key ?? process.env.FOREGLOW_KEY, base: flag.base ?? process.env.FOREGLOW_URL ?? HOME });
  const line = (s) => `${s.at.slice(0, 16).replace('T', ' ')}  ${(s.kind ?? '').padEnd(16)} ${(s.symbol ?? '').padEnd(12)} ${s.source_url}`;
  const q = { kind: flag.kind, symbol: flag.symbol };
  const run = {
    signs: async () => { const r = await f.signs({ ...q, limit: flag.limit ?? 25 }); return [r, r.signs.map(line)]; },
    token: async () => { if (!arg) throw new Error('token needs a ticker or an address'); const r = await f.token(arg); return [r, [`${r.token?.symbol ?? arg}  ${r.token?.name ?? ''}  ${r.token?.address ?? ''}`, ...r.signs.map(line)]]; },
    week: async () => { const r = await f.week(arg); return [r, [`${r.week}  ${r.from.slice(0, 10)} to ${r.to.slice(0, 10)}`, ...Object.entries(r.counts ?? {}).map(([k, n]) => `${k.padEnd(18)} ${n}`)]]; },
    prs: async () => { const r = await f.proposals(); return [r, r.proposals.length ? r.proposals.map((p) => `#${p.pr}  ${p.symbols.join(' ')}  ${p.url}`) : ['None open right now.']]; },
    gaps: async () => { const r = await f.gaps(); return [r, [`${r.stock_without_feed.length} stock tokens without a feed: ${r.stock_without_feed.map((x) => x.symbol).join(' ')}`, `${r.feed_without_registry.length} feeds without a token: ${r.feed_without_registry.map((x) => x.ticker).join(' ')}`]]; },
    unlocks: async () => { const r = await f.unlocks(arg ?? 30); return [r, r.unlocks.map((x) => `${x.unlock_at.slice(0, 10)}  ${(x.symbol ?? '?').padEnd(12)} ${x.percent_of_supply != null ? `${x.percent_of_supply.toFixed(2)}% of supply` : ''}  ${x.token}`)]; },
    record: async () => { const r = await f.record(); return [r, [`${r.listed} of ${r.total} registry tokens got listed`, ...r.tokens.map((t) => `${t.symbol.padEnd(12)} ${t.registry_at.slice(0, 10)}  ${t.listed_at ? `listed ${t.listed_at.slice(0, 10)}` : 'not listed'}`)]]; },
    status: async () => { const r = await f.status(); return [r, r.sources.map((s) => `${s.name.padEnd(18)} ${s.off ? 'not switched on' : s.ok ? `ok ${s.ok_at}` : `behind ${s.err ?? ''}`}`)]; },
  };
  if (cmd === 'follow') { for await (const s of f.follow(q)) console.log(flag.json ? JSON.stringify(s) : line(s)); return; }
  if (!run[cmd]) { console.log(HELP); process.exitCode = cmd && cmd !== 'help' ? 1 : 0; return; }
  const [raw, text] = await run[cmd](); console.log(flag.json ? JSON.stringify(raw, null, 2) : text.join('\n'));
}
const me = typeof process !== 'undefined' && process.argv?.[1] ? (await import('node:url')).pathToFileURL((await import('node:fs')).realpathSync(process.argv[1])).href : '';
if (me === import.meta.url) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
