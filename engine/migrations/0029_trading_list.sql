-- The trading contract publishes the tokens it is approved to trade (getAllApprovedTokens). The first read is a baseline.
CREATE TABLE approved_state (token_key TEXT PRIMARY KEY, on_list INTEGER NOT NULL, seen_at TEXT NOT NULL);
-- When the two listed tokens joined it, read from past chain state: absent one block earlier, present at this block.
INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note) VALUES
  ('approved', 'hoodeth:cashcat', '2026-08-05T10:32:17Z', 'https://robinhoodchain.blockscout.com/block/28416243', 'block 28416243', 'Joined the approved list of trading contract 0x51C7…2a7F at block 28416243. Added by Foreglow on 26 Dec 2026 from past chain state'),
  ('approved', 'hoodeth:pons', '2026-09-01T10:45:33Z', 'https://robinhoodchain.blockscout.com/block/51658595', 'block 51658595', 'Joined the approved list of trading contract 0x51C7…2a7F at block 51658595. Added by Foreglow on 26 Dec 2026 from past chain state');
-- Old news: nobody who is up to date gets an alert for these two.
UPDATE watches SET last_sign_id = (SELECT MAX(id) FROM signs) WHERE last_sign_id >= (SELECT MIN(id) FROM signs WHERE kind = 'approved') - 1;
UPDATE alerts SET last_sign_id = (SELECT MAX(id) FROM signs) WHERE last_sign_id >= (SELECT MIN(id) FROM signs WHERE kind = 'approved') - 1;
UPDATE pushes SET last_sign_id = (SELECT MAX(id) FROM signs) WHERE last_sign_id >= (SELECT MIN(id) FROM signs WHERE kind = 'approved') - 1;
