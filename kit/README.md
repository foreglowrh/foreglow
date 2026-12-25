# foreglow

Client and command line for Foreglow: public signs of Robinhood Chain tokens. No dependencies.

    npx foreglow week
    npx foreglow token CASHCAT
    npx foreglow follow --kind registry,listing --json

```js
import { Foreglow } from 'foreglow';
const f = new Foreglow({ key: process.env.FOREGLOW_KEY });
for await (const sign of f.follow({ kind: 'listing' })) console.log(sign);
```

A sign is a public record, not a prediction. MIT licence.
