# Security

Report a problem privately: open a draft advisory under **Security > Report a vulnerability** in this repository. Please do not open a public issue first.

- Foreglow never asks for a seed phrase or private key. Sign-in is one EIP-4361 message: no gas, no approval, no transfer.
- API keys and session tokens are stored as SHA-256 hashes.
- Webhooks go only to public https addresses, checked after DNS on the connection itself.
- Usage counts hold a day, an event name and a number. No IP address, no wallet.
- The signing seed lives in `data/pq-seed` or `PQ_SEED` on the server and is never served or logged.
