// Visitor addresses are only ever used to count requests. They are keyed with a random value that lives in memory
// and changes at every start, so a stored value cannot be turned back into an address, and rows drop it after a day.
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
let key;
export async function ipKey(label, req) {
  key ??= crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode(`${label}:${req.headers.get('cf-connecting-ip') ?? 'unknown'}`)));
}
/** Every poll: rows older than a day forget the address value. */
export async function forgetIps(db, now = Date.now()) {
  const day = new Date(now - 86400e3).toISOString();
  for (const [t, at] of [['seals', 'sealed_at'], ['asks', 'at'], ['watches', 'created_at']]) await db.prepare(`UPDATE ${t} SET ip_hash = '' WHERE ip_hash <> '' AND ${at} < ?`).bind(day).run();
}
