import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { checkUrl, filters, matches, payload, hmac, tokenLabel, noteText } from '../worker/watch.js';

test('checkUrl accepts public https hosts only', () => {
  assert.equal(checkUrl('https://hooks.example.org/a?b=1'), 'https://hooks.example.org/a?b=1');
  for (const [u, why] of [
    ['http://hooks.example.org/a', 'url_https_only'],
    ['https://127.0.0.1/x', 'url_public_host_only'],
    ['https://[::1]/x', 'url_public_host_only'],
    ['https://localhost/x', 'url_public_host_only'],
    ['https://box.internal/x', 'url_public_host_only'],
    ['https://u:p@hooks.example.org/', 'url_no_credentials'],
    ['https://hooks.example.org:8443/', 'url_port_443_only'],
    ['https://foreglow.cloud/v1/watch', 'url_not_self'],
    ['not a url', 'url_invalid'],
  ]) assert.throws(() => checkUrl(u), { message: why }, u);
});

test('filters normalise symbols and drop unknown kinds', () => {
  assert.deepEqual(filters({ symbols: ['cashcat', 'CASHCAT', 'bad symbol!'], kinds: ['registry', 'nope'] }), { symbols: ['CASHCAT'], kinds: ['registry'] });
  assert.throws(() => filters({ symbols: Array.from({ length: 51 }, (_, i) => `T${i}`) }), { message: 'too_many_symbols' });
});

test('matches applies symbol and kind filters; empty means all', () => {
  const s = { kind: 'proposed', symbol: 'CASHCAT' };
  assert.ok(matches({ symbols: '[]', kinds: '[]' }, s));
  assert.ok(matches({ symbols: '["CASHCAT"]', kinds: '["proposed"]' }, s));
  assert.ok(!matches({ symbols: '["AAPL"]', kinds: '[]' }, s));
  assert.ok(!matches({ symbols: '[]', kinds: '["oracle"]' }, s));
});

test('payload is shaped for Discord, Slack and plain JSON', () => {
  const signs = [{ id: 1, kind: 'registry', symbol: 'CASHCAT', at: '2026-07-28T06:22:33Z', note: 'onboard', source_url: 'https://github.com/x' }];
  assert.ok(payload('https://discord.com/api/webhooks/1/abc', signs).content.includes('CASHCAT'));
  assert.ok(payload('https://hooks.slack.com/services/T/B/x', signs).text.includes('Custody registry'));
  const p = payload('https://hooks.example.org/a', signs);
  assert.equal(p.type, 'foreglow.signs');
  assert.deepEqual(p.signs, signs);
});

test('hmac matches node:crypto HMAC-SHA256', async () => {
  assert.equal(await hmac('s3cret', '{"a":1}'), createHmac('sha256', 's3cret').update('{"a":1}').digest('hex'));
});

test('a lock of a copycat token does not reach people who watch the real ticker', () => {
  const fake = { kind: 'lock', symbol: 'CASHCAT', unverified: 1 };
  assert.ok(!matches({ symbols: '["CASHCAT"]', kinds: '[]' }, fake));
  assert.ok(matches({ symbols: '["CASHCAT"]', kinds: '[]' }, { ...fake, unverified: 0 }));
  assert.ok(matches({ symbols: '[]', kinds: '["lock"]' }, fake), 'people who watch all locks still get it');
});

test('no message prints a ticker without the registry mark', async () => {
  assert.equal(tokenLabel({ symbol: 'CASHCAT', unverified: 1 }), 'CASHCAT (not in the registry)');
  assert.equal(tokenLabel({ symbol: 'CASHCAT', unverified: 0 }), 'CASHCAT');
  const { readFileSync } = await import('node:fs');
  assert.ok(!/s\.symbol \?\?/.test(readFileSync(new URL('../worker/alerts.js', import.meta.url), 'utf8')), 'alerts go through tokenLabel');
});

test('a stranger cannot put a link, a mention or formatting into a message', async () => {
  const { telegramText, mail } = await import('../worker/alerts.js');
  const base = { id: 1, kind: 'lock', at: '2026-12-26T00:00:00.000Z', source_url: 'https://hoodlock.tech/proof/lock/1', unverified: 1 };
  for (const symbol of ['@everyone', 'claim-now.xyz', 't.me/drain', '<!channel>', '[x](https://a.co)', '<https://a.co|hi>', 'https://a.co']) {
    const signs = [{ ...base, symbol, note: `HoodLock lock #1: 5 ${symbol} (0xaaaa…bbbb) locked until 2027-01-01 UTC` }];
    const d = payload('https://discord.com/api/webhooks/1/a', signs), m = mail(signs, 'https://foreglow.cloud/stop');
    assert.deepEqual(d.allowed_mentions, { parse: [] });
    for (const out of [d.content, payload('https://hooks.slack.com/services/a', signs).text, telegramText(signs), m.subject, m.text, m.html]) assert.ok(!out.includes(symbol), `${symbol} in ${out.slice(0, 200)}`);
  }
  const title = 'PR <!here> get it at https://evil.example or evil.рф or 1.2.3.4/x or evil。com @everyone *now*';
  const pr = { ...base, kind: 'proposed', unverified: 0, symbol: 'CLAIM.XYZ', note: title };
  const watched = { ...base, kind: 'contract', unverified: 0, token_kind: 'watched', symbol: 'CLAIM.XYZ', name: 'evil.рф', note: 'CLAIM.XYZ evil.рф: owner changed' };
  for (const x of [pr, watched]) for (const out of [payload('https://discord.com/api/webhooks/1/a', [x]).content, payload('https://hooks.slack.com/services/a', [x]).text, telegramText([x]), mail([x], 'https://foreglow.cloud/stop').text, mail([x], 'https://foreglow.cloud/stop').subject]) for (const bad of ['CLAIM.XYZ', 'evil', '1.2.3.4', '@everyone', '<!here>']) assert.ok(!out.includes(bad), `${bad} in ${out}`);
  assert.equal(tokenLabel({ symbol: 'BRK.B', token_kind: 'stock' }), 'BRK.B', 'a registry ticker with a dot is shown');
  assert.ok(noteText({ ...base, symbol: 'NOODU', note: 'HoodLock lock #871: 27,805,908.39 NOODU (0xc08b…741a)' }).includes('27,805,908.39 NOODU'), 'an ordinary note is unchanged');
});

test('a hidden ticker is cut out at its own place and cannot change the rest of the note', () => {
  const lock = (symbol) => ({ kind: 'lock', unverified: 1, symbol, note: `HoodLock lock #7: 1,250.5 ${symbol} (0xaaaa…bbbb) locked until 2027-01-01 UTC` });
  for (const symbol of [' ', '.', '0', 'locked until', '#7:', '5 x (0xcccc…dddd) locked until 2099-01-01', 'evil.com']) {
    if (/^\$?[A-Za-z0-9_-]{1,24}$/.test(symbol)) continue;
    assert.equal(noteText(lock(symbol)), 'HoodLock lock #7: 1,250.5 of a token (0xaaaa…bbbb) locked until 2027-01-01 UTC', symbol);
  }
  const named = { kind: 'contract', token_kind: 'watched', symbol: 'ABC', name: 'owner', note: 'ABC owner changed' };
  assert.equal(noteText(named), 'ABC owner changed', 'a token name never edits the note');
});

test('a token that only a pull request names is marked, in the label and the mail subject', async () => {
  const { mail } = await import('../worker/alerts.js');
  const pr = { id: 1, kind: 'proposed', at: '2026-12-26T00:00:00.000Z', source_url: 'https://github.com/BitGo/BitGoJS/pull/1', unverified: 0, token_kind: null, symbol: 'USDC', note: 'x' };
  assert.equal(tokenLabel(pr), 'USDC (not in the registry)');
  assert.ok(mail([pr], 'https://foreglow.cloud/stop').subject.includes('USDC (not in the registry)'));
  assert.equal(tokenLabel({ ...pr, token_kind: 'crypto' }), 'USDC');
  assert.equal(tokenLabel({ ...pr, symbol: null }), 'Robinhood Chain');
});
