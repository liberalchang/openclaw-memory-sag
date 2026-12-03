# Verify and report

## 1. Structural check: one call, exceptions only

Run `sag_lifecycle` (`action: "verify"`) over every published ID (up to 100 per call). Supply
expectations from your plan, never copied from saved output:

- `expectedRevision`/`expectedHash` from receipts (a full hash or a row's
  16-character prefix).
- `owner`, `occurred_at`, `source_page`, `from`, `to`, `label`
  compare exactly; `null` asserts absence; omitted skips.
- `expectedEntities`/`expectedDependencies`: required members (extras allowed).

It checks metadata and typed memberships only; it does not resolve authored
links. List `sag_connections` rows and compare them with the intended IDs
yourself, page by page, following `nextOffset`.

It returns exceptions only. Follow `nextOffset` with the same records and
snapshot; restart if the snapshot changes. Passed checks need no structural
readback.

## 2. Investigate exceptions and links

- Read `sag_connections` `links`/`backlinks` rows for each published page and
  compare them with the intended stable IDs; follow `nextOffset`. A missing or
  ambiguous row names the link to fix in the body.

## 3. Semantic review: read only what needs judgment

Structure passing does not prove meaning. Review:

- Prose you wrote: does it say what the source says, with readable citations?
- Quotes and attributions: read the cited lines with
  `sag_evidence_read({id, path, sha256, startLine, endLine})`;
  `verification.hashMatches` checks bytes, not truth or speaker identity.

Keep reads bounded: read identity with `sag_record` and cited passages with
`sag_evidence_read`. Don't fetch every body or original just to confirm
publication; review prose from the drafts you published, and read a saved body
only when a check fails or an existing page's merged result needs judgment.

Retrieval: confirm one exact lookup and one distinctive keyword search. A
`degraded: true` search result is not an empty vault.

## 4. Report

- Created, updated and reused records; retained sources; checks run; failures;
  unresolved identities; conflicts; partial work. One receipt never means a
  multi-page workflow is complete.
- In Control UI chat, link titles to
  `/plugin?plugin=memory-sag&id=overview&p.agent=AGENT&p.vault=VAULT&p.record=RECORD`
  using `agent` and `vault` from `sag_status` (never `writtenByAgentId`)
  and the observed record ID, URL-encoded. Keep a known base path. If you can't
  establish the location, give the title and ID without a link. Never invent an
  origin, port or ID.
