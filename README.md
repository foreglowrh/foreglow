<img src=".github/assets/banner.jpg" width="1600" alt="Foreglow. Public records, in order. CASHCAT: pull request Jul 27, registry Jul 28, OFC list Jul 28, in the app Aug 6.">

# Foreglow

Look up a Robinhood Chain token and see its public records in order: BitGo pull request, custody registry, Chainlink feed, trading contract, app listing. Every record links to its proof.

A sign is a public record, not a prediction. Most tokens in the registry have not been listed: [see the record](https://foreglow.cloud/record).

**Site:** https://foreglow.cloud · **Docs:** https://foreglow.cloud/docs · **X:** [@foreglowcloud](https://x.com/foreglowcloud)

## Try it without installing

```sh
curl https://foreglow.cloud/api/token/CASHCAT
curl https://foreglow.cloud/v1/signs?limit=5
```

For AI agents, the MCP server is at `https://foreglow.cloud/mcp`: 13 tools, no key.

## Command line

One file, no dependencies, Node 18 or newer. It is in [`kit/`](kit).

```sh
node kit/foreglow.mjs week
node kit/foreglow.mjs token CASHCAT
node kit/foreglow.mjs follow --kind registry,listing --json
```

## Run the engine

Node 22.13 or newer. Data is one SQLite file in `data/`.

```sh
npm ci && npm --prefix engine ci
npm start     # http://localhost:3560
npm test
```

The first read of every source takes a few minutes. Copy `.env.example` to `.env` to switch on the optional parts. The website's pages are not in this repository, so the server answers as an API.

| Folder | What it does |
|---|---|
| `engine/worker` | Reads the sources; signs, seals, accounts, alerts, MCP |
| `engine/contracts` | Two small Solidity contracts for hourly proofs, live on Robinhood Chain |
| `server` | Runs the engine on Node, adds prices and unlocks, draws share cards |
| `kit` | Command line and library |

## Contracts on Robinhood Chain (chain id 4663)

| Contract | Address | What it does |
|---|---|---|
| [SignAnchors](engine/contracts/SignAnchors.sol) | [`0x9C447206A6284164209Fb1e626730553F9169299`](https://repo.sourcify.dev/4663/0x9C447206A6284164209Fb1e626730553F9169299) | Logs one event per anchor. No owner. |
| [SignRoots](engine/contracts/SignRoots.sol) | [`0x3d1700893Cd185738483F9961A3e6693f5505bf8`](https://repo.sourcify.dev/4663/0x3d1700893Cd185738483F9961A3e6693f5505bf8) | Keeps one root per anchor and checks a sign's text against it. Only the anchor wallet stores roots, and a stored root cannot change. |

Neither contract can be upgraded or holds funds. Both sources are verified on Sourcify. They have not been audited by an outside firm.

## What is not switched on yet

Private questions on the server's own key, paid calls and holder levels. The [roadmap](https://foreglow.cloud/roadmap) says what runs today.

## Licence

`kit/` is MIT. Bundled third-party files keep their own licences. The rest is published to read and check; no licence to reuse it is given yet.

Not affiliated with Robinhood, BitGo or Chainlink. Built on Robinhood Chain. Nothing here is financial advice.
