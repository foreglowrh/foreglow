// The public nodes can be a few seconds behind each other, so a transaction sent right after another one may be given
// a number that is already used. The last number used is remembered for two minutes and the next one is never lower.
const used = new Map();
export async function nextNonce(client, address, now = Date.now()) {
  const seen = await client.getTransactionCount({ address, blockTag: 'pending' }), last = used.get(address);
  return last && now - last.at < 120_000 ? Math.max(seen, last.nonce + 1) : seen;
}
export const usedNonce = (address, nonce, now = Date.now()) => { used.set(address, { nonce, at: now }); };
