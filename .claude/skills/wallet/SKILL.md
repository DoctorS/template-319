---
name: wallet
description: Exact money calculations and cross-replica concurrency.
---

# Wallet

- Store money as PostgreSQL NUMERIC(18, 2). Use bigint minor units for
  calculations and decimal strings at the GraphQL boundary, never floating point.
- Execute balance checks and ledger inserts in one database transaction.
- Lock all affected accounts with SELECT FOR NO KEY UPDATE in ascending id order.
  Process-local locks and sticky sessions cannot protect shared accounts.
- Require an idempotency key. Insert its complete text into wallet_requests with
  ON CONFLICT DO NOTHING before account locks, compare replay payloads, and keep
  the unique ledger key as the final guard. Do not hash keys for locking.
- Keep one request key per database transaction. Lock hierarchy is request key,
  then accounts in ascending id order. No network calls inside transactions.
- Bound lock and statement waits. Retry whole transactions at most three times
  for structured deadlock, serialization or lock-timeout errors. Never retry
  arbitrary failures or individual statements inside an aborted transaction.
- Balance includes completed movements. Available subtracts unresolved outgoing
  holds. A terminal child resolves the entire hold, releasing any unused amount.
- Do not cache money in individual replicas.
