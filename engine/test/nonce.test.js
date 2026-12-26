import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextNonce, usedNonce } from '../worker/nonce.js';

test('a node that is behind does not make the next transaction reuse a number', async () => {
  const node = (n) => ({ getTransactionCount: async () => n });
  assert.equal(await nextNonce(node(2), '0xa', 0), 2);
  usedNonce('0xa', 2, 0);
  assert.equal(await nextNonce(node(2), '0xa', 1000), 3); // behind
  assert.equal(await nextNonce(node(5), '0xa', 1000), 5); // ahead
  assert.equal(await nextNonce(node(2), '0xb', 1000), 2); // another wallet
  assert.equal(await nextNonce(node(2), '0xa', 121_000), 2); // the earlier one never arrived: its number is used again
});
