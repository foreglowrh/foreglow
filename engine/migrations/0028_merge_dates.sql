-- A registry or OFC entry is public in BitGo's list from the merge of its pull request, not from the date written in the
-- commit. Merge times below are GitHub's (GET /repos/BitGo/BitGoJS/commits/{sha}/pulls, read 2026-12-26).
UPDATE signs SET at = CASE ref
  WHEN '103baf9' THEN '2026-06-10T08:54:29Z' WHEN 'cf0dcb4' THEN '2026-06-24T11:51:05Z' WHEN '685b13a' THEN '2026-07-06T07:17:57Z'
  WHEN 'd958209' THEN '2026-07-28T07:09:00Z' WHEN 'f7e405a' THEN '2026-07-28T13:02:34Z' WHEN '90cfd92' THEN '2026-08-14T16:39:34Z'
  WHEN '5d1a498' THEN '2026-08-28T10:45:57Z' WHEN '8ff8cd9' THEN '2026-08-31T08:42:13Z' WHEN 'df1605b' THEN '2026-09-17T07:28:09Z'
  WHEN '42e149c' THEN '2026-09-29T09:35:59Z' WHEN '6a7f49b' THEN '2026-10-08T09:55:38Z' WHEN 'c53a53a' THEN '2026-11-12T08:55:32Z'
  WHEN 'd676f7d' THEN '2026-11-16T10:04:11Z' ELSE at END
WHERE kind IN ('registry', 'ofc') AND (anchor_id IS NULL OR anchor_id IN (SELECT id FROM anchors WHERE status = 'unsent'));
-- A signed batch covers the text of its signs, dates included. Batches that never reached the chain are made again.
UPDATE signs SET anchor_id = NULL, leaf_index = NULL WHERE anchor_id IN (SELECT id FROM anchors WHERE status = 'unsent');
UPDATE seals SET anchor_id = NULL, leaf_index = NULL WHERE anchor_id IN (SELECT id FROM anchors WHERE status = 'unsent');
UPDATE verdicts SET anchor_id = NULL, leaf_index = NULL WHERE anchor_id IN (SELECT id FROM anchors WHERE status = 'unsent');
DELETE FROM anchors WHERE status = 'unsent';
-- Address values stored before they were keyed.
UPDATE seals SET ip_hash = ''; UPDATE asks SET ip_hash = ''; UPDATE watches SET ip_hash = '';
