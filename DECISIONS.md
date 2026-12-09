# Design decisions

Implementation, technical rationale and local verification are AI-assisted at the
owner's explicit request. This record does not imply independent human authorship
or that the owner personally ran the checks.

## Application structure

Chosen: A NestJS `WalletModule` with typed resolvers, a domain service and a
request-scoped `WalletLoader` (`src/wallet`).

Two identical replicas serve the same GraphQL API. Microservices, TCP contracts and
CQRS add coordination without helping this task. Existing template files are kept
where useful; only necessary bootstrap, schema and deployment fixes are retained.

## GraphQL fields and batching

Chosen: `@ResolveField` / `@Parent` and standard DataLoader, rather than assembling
the full user response or manually interpreting GraphQL selections.

GraphQL itself handles aliases, fragments and directives. Each loader batches
requested IDs and caches only within one request, preventing N+1 queries and stale
cross-replica caches. A name-only query reads only the user. Balance and available
share the same SQL result. Transactions have their own `limit` argument and cache
key, so aliases with different limits cannot return each other's cached page.

The whole response is no longer wrapped in one repeatable-read transaction:
separate field batches can observe different committed states. This keeps lazy
field execution straightforward; a requirement for a whole-response snapshot
would need an explicit request-wide transaction lifecycle. Write safety is
independent of this read consistency choice.

## Money

Chosen: `NUMERIC(18, 2)`, bigint minor-unit arithmetic and GraphQL decimal strings
(`prisma/schema.prisma`, `src/wallet/money.ts`, `src/wallet/money.scalar.ts`).

Binary floats cannot reliably represent decimal money or very large amounts.
Inputs allow two fractional digits and 16 integer digits; the supported currencies
use that scale. A different currency scale needs explicit metadata. The SQL amount
constraint excludes `NaN`, which PostgreSQL otherwise considers greater than zero.

## Balances, holds and statistics

Chosen: Ledger-derived SQL aggregates with explicit status and UTC rules
(`src/wallet/wallet.service.ts`).

Balance is completed incoming minus completed outgoing; available subtracts
unresolved outgoing holds. A terminal child settles the full reservation: #24
captures 64.50 of hold #23's 80.00, and #26 releases failed hold #25. Incoming holds
and failed movements do not create spendable funds. Completed refunds do not erase
the original posting. These are explicit assumptions; hold lifecycle APIs would
also need endpoint, capture-limit and competing-transition validation.

Monthly stats include completed external movements, grouped by UTC month and
currency. Own-account transfers are excluded; refunds add income and chargebacks
add expense in their posting month. Transactions #11 and #21 belong to February,
#45 to March and #58 to January. No FX policy is invented to combine currencies.

## Concurrency and idempotency

Chosen: Claim the full request key, lock accounts in ascending ID order with
`FOR NO KEY UPDATE`, then check funds and insert one completed ledger row.

The claim insert uses `ON CONFLICT DO NOTHING`, so competing requests for the same
key wait before the next `READ COMMITTED` statement reads the winner's receipt.
Payloads must match. Claims and postings commit or roll back together. The unique
ledger key is an independent final guard; keys are not hashed or expired on a short
TTL. Claims have no account foreign keys that could introduce earlier implicit
account locks. Foreign-key `KEY SHARE` checks remain compatible with account locks.

This lock order prevents account lock cycles among current API writes. A transfer
is one row with both endpoints, so there is no separate debit or credit to lose.
`READ COMMITTED` gives the funds query a fresh snapshot after waiting. All other
writers must obey the same protocol; arbitrary administrative SQL can bypass the
funds check or introduce a different lock order. No universal absence of deadlocks
is claimed.

## Timeouts and retries

Chosen: Bounded waits and at most three complete attempts with jitter
(`src/prisma/transaction-retry.ts`).

Lock timeout is 1 second, statement timeout 3 seconds, acquisition timeout 2 seconds
and transaction lifetime 5 seconds per attempt. Confirmed aborts (`40P01`, `40001`,
`55P03` or Prisma `P2034`) permit a whole-transaction retry. Error-message matching,
retrying isolated statements and silently retrying uncertain commits are avoided.
Exhausted contention returns `TEMPORARILY_UNAVAILABLE`; callers retry with the same
key. Real deadlock and sustained-contention tests verify rollback and recovery.

## IDs and migrations

Chosen: Keep the original migrations and serial IDs; append corrective migrations.

Explicit seed IDs require sequence repair before concurrent inserts. Sequence gaps
are normal. Integer IDs preserve the template contract but need a bigint/string or
UUID migration before the 32-bit range is exhausted. A separate Compose migration
job gates both replicas. Prisma tracks applied migrations; startup does not reseed.
This setup does not claim zero-downtime rolling schema upgrades.

## GraphQL limits

Chosen: Apollo's `maxRecursiveSelections: 200`, bounded request bodies, nginx rate
limits and `transactions(limit: 100)` with range 0–500.

The custom AST walker is unnecessary. Standard GraphQL validation and Apollo's
expanded-selection limit handle malformed and excessive documents. The wallet
schema has no recursive object relations. SQL limits each requested history page;
balances and monthly statistics always cover the full ledger.

## Build and operation

Chosen: Pinned image digests, generated client, non-root runtime and persistent data
(`Dockerfile`, `docker-compose.yml`, `Makefile`).

The generated client uses `.js` imports for compiled ESM. Installation and builds
use the lockfile; generated code is ignored. Separate build stages keep development
and migration tools out of the API runtime. Normal startup/shutdown preserve the
volume. Explicit volume removal is a destructive local reset. Integration tests
remove only their own fixtures. Patches require deliberate image-pin updates.

## Deployment limits

Chosen: Loopback-only local defaults and an optional shared service token.

A token grants access to all accounts; public end-user access needs identity and
ownership checks. TLS, restricted database roles, backups, restore drills and
monitoring belong to the deployment. The sample credentials and seeded customers
are for demonstration. The supplied GitLab pipeline requires privileged Docker in
Docker and has not been run on a hosted GitLab runner here.
