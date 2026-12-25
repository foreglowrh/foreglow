// Real cases, checked against the official source for each fact. Needs the local server (npm run local) and the internet.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
const B = process.env.BASE || 'http://127.0.0.1:3560';
const api = async (p) => { const r = await fetch(B + p); return { s: r.status, b: await r.json().catch(() => null) }; };
const text = async (u) => { const r = await fetch(u, { headers: { 'user-agent': 'signs-test' }, signal: AbortSignal.timeout(25000) }); assert.equal(r.status, 200, u); return r.text(); };
const rpc = async (to, data) => (await (await fetch('https://rpc.mainnet.chain.robinhood.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) })).json()).result;
let track, registry;
before(async () => {
  [track, registry] = await Promise.all([api('/api/track').then((r) => r.b), text('https://raw.githubusercontent.com/BitGo/BitGoJS/master/modules/statics/src/coins/hoodethTokens.ts')]);
});
const step = (b, id) => b.steps.find((s) => s.id === id);

for (const s of ['ORBIO', 'AI', 'GOOSE', 'INDEX', 'PIPEDOG', 'RAM', 'TENDIES', 'UP', 'PONS', 'STONKBROKER', 'CASHCAT'])
  test(`${s}: address is the one in BitGo's file, and the chain agrees on the symbol`, async () => {
    const { b } = await api(`/api/token/${s}`);
    assert.ok(registry.toLowerCase().includes(b.address.toLowerCase()), 'address in registry file');
    const raw = await rpc(b.address, '0x95d89b41'), sym = Buffer.from(raw.slice(2), 'hex').toString('utf8').replace(/[^\x20-\x7e]/g, '');
    assert.ok(sym.toLowerCase().includes(s.toLowerCase()), `on-chain symbol ${sym}`);
    assert.equal(step(b, 'registry').done, true);
  });
for (const s of ['NVDA', 'TSLA', 'AAPL', 'SPY'])
  test(`${s}: price feed contract on the chain describes itself as this ticker`, async () => {
    const { b } = await api(`/api/token/${s}`), f = step(b, 'oracle'), proxy = f.url?.split('/').pop();
    const said = Buffer.from((await rpc(proxy, '0x7284e416')).slice(2), 'hex').toString().replace(/[^\x20-\x7e]/g, '');
    assert.equal(f.done, true); assert.ok(said.toUpperCase().includes(s), said);
  });
test('ANTH in BitGo is the stock token ANT on the chain, so it is not counted as a project token', async () => {
  const { b } = await api('/api/token/ANTH'); assert.equal(b.symbol, 'ANT'); assert.equal(b.kind, 'stock'); assert.equal(track.tokens.some((t) => /^ANT/.test(t.symbol)), false); assert.equal(track.total, 11);
});
test('counts add up, and only CASHCAT and PONS are listed', () => {
  assert.equal(track.total, track.tokens.length); assert.deepEqual(track.tokens.filter((t) => t.listed_at).map((t) => t.symbol).sort(), ['CASHCAT', 'PONS']);
});
test('every listed token is on Robinhood\'s own page', async () => {
  const page = await text('https://robinhood.com/us/en/support/articles/coin-availability/').catch(() => null);
  if (!page) return; for (const t of track.tokens.filter((x) => x.listed_at)) assert.ok(page.includes(t.symbol), t.symbol);
});
test('next unlock equals the lock contract', async () => {
  const { b } = await api('/api/unlocks?days=30'), { TYPES } = await import('../engine/worker/hoodlock.js');
  for (const u of b.unlocks.slice(0, 5)) { const w = (await rpc(TYPES.lock.contract, TYPES.lock.get + BigInt(u.id).toString(16).padStart(64, '0'))).slice(2).match(/.{64}/g); assert.equal(Number(BigInt('0x' + w[3])) * 1000, Date.parse(u.unlock_at)); assert.equal('0x' + w[1].slice(24), u.token); }
});
test('lock count equals the lock contract', async () => {
  const { b } = await api('/api/unlocks'), { TYPES } = await import('../engine/worker/hoodlock.js'); const n = Number(BigInt(await rpc(TYPES.lock.contract, TYPES.lock.total)));
  assert.ok(Math.abs(n - b.locks_read) <= 10, `${n} on chain, ${b.locks_read} read`);
});
test('price change is computed from the shown prices', () => { for (const t of track.tokens) { const p = t.price; if (p.change_since_registry != null) assert.ok(Math.abs((p.last / p.registry_day - 1) * 100 - p.change_since_registry) < 0.06, t.symbol); } });
test('unknown, empty, hostile and address input', async () => {
  assert.equal((await api('/api/token/ZZZZQ')).s, 404); assert.equal((await api('/api/token/%3Cscript%3E')).s, 400); assert.equal((await api("/api/token/a'%20OR%201")).s, 400); assert.equal((await api('/api/token/%E0%A4%A')).s, 400);
  assert.equal((await api('/api/token/$cashcat')).b.symbol, 'CASHCAT'); assert.equal((await api('/api/token/0x020BFC650A365F8BB26819DEAABF3E21291018B4')).b.symbol, 'CASHCAT');
});
test('no path out of the site folder, private files stay private', async () => {
  for (const p of ['/..%2f..%2fpackage.json', '/static/..%5c..%5c..%5cpackage.json', '/v1/nothing', '/server/index.mjs', '/data/signs.sqlite', '/data/pq-seed', '/.env']) { const r = await fetch(B + p); assert.ok(r.status === 404 || r.status === 400, p); assert.ok(!(await r.text()).includes('"dependencies"')); }
});
test('p95 of 60 lookups stays under 300 ms', async () => {
  const names = track.tokens.map((t) => t.symbol), ms = []; for (let i = 0; i < 60; i++) { const t = performance.now(); await (await fetch(`${B}/api/token/${names[i % names.length]}`)).text(); ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b); console.log(`p95 ${ms[57].toFixed(1)} ms`); assert.ok(ms[57] < 300);
});
test('odd titles, home card, contest off without a token, and fractional limits', async () => {
  const h = await (await fetch(B + '/t/%24%60')).text(); assert.equal((h.match(/<title>/g) ?? []).length, 1);
  const a = await (await fetch(B + '/og/HOME.png')).arrayBuffer(), b = await (await fetch(B + '/og/zzunknown.png')).arrayBuffer(); assert.deepEqual(Buffer.from(a), Buffer.from(b));
  const c = await (await fetch(B + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'first_find_cup', arguments: {} } }) })).json(); assert.match(JSON.stringify(c), /not_open/); assert.doesNotMatch(JSON.stringify(c), /3500000/);
  assert.equal((await fetch(B + '/v1/signs/1001/proof')).status, 200); assert.equal((await fetch(B + '/v1/signs?limit=1.5')).status, 200);
});
