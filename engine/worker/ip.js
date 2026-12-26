// Visitor addresses are only ever used to count requests. They are keyed with a random value that lives in memory
// and changes at every start, so a stored value cannot be turned back into an address, and rows drop it after a day.
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
let key;
/** One IPv6 customer holds at least a /64, so the first four groups are what gets counted. IPv4 stays as it is. */
export function network(ip) {
  if (!ip.includes(':')) return ip;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  const [a, b] = ip.toLowerCase().split('%')[0].split('::'), head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
  const all = b === undefined ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return `${all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
export async function ipKey(label, req) {
  key ??= crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode(`${label}:${network(req.headers.get('cf-connecting-ip') ?? 'unknown')}`)));
}
/** Every poll: rows older than a day forget the address value. */
export async function forgetIps(db, now = Date.now()) {
  const day = new Date(now - 86400e3).toISOString();
  for (const [t, at] of [['seals', 'sealed_at'], ['asks', 'at'], ['watches', 'created_at']]) await db.prepare(`UPDATE ${t} SET ip_hash = '' WHERE ip_hash <> '' AND ${at} < ?`).bind(day).run();
}
