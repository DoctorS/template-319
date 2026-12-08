# Design decisions

This technical record, including its rationale, was written by an AI coding
assistant at the repository owner's explicit request. It documents the current
implementation and its tradeoffs; it does not claim independent human authorship
or that the owner personally performed the checks. The owner will communicate
that assistance to the client separately.

## Money type

Chosen: PostgreSQL `NUMERIC(18, 2)`, bigint minor units where application arithmetic
is needed, and decimal strings in GraphQL (`prisma/schema.prisma`,
`src/wallet/money.ts`, `src/wallet/money.scalar.ts`).

Binary floating point is unsuitable for exact balances: adding 0.10 and 0.20
must produce exactly 0.30. PostgreSQL performs sums and comparisons as exact
numeric operations, and the application never converts money to JavaScript
`number`. Strings preserve this guarantee at the JSON boundary, including amounts
above JavaScript's safe integer precision. The README consequently shows
`"5723.68"`, not a JSON floating point value.

Two fractional digits are a deliberate restriction for the currencies in the
sample. The mutation limit is 16 integer digits and two fractional digits. SQL
aggregate totals can exceed an individual transaction's precision without being
converted back to that constrained column. Supporting currencies with other
minor-unit scales would require currency metadata and a revised input contract.
The database's positive-amount constraint also includes a finite upper bound:
PostgreSQL treats `NUMERIC NaN` as greater than finite values, so `amount > 0`
alone would admit it. See the [PostgreSQL numeric type documentation](https://www.postgresql.org/docs/17/datatype-numeric.html).

## Primary keys and seed data

Chosen: Retain the supplied `SERIAL` primary keys and repair all three sequences
after the explicit seed IDs (`prisma/migrations/20261208160000_wallet_integrity/migration.sql`).

Explicit inserts do not advance a serial sequence. Without repair, the first API
insert could attempt to reuse an existing ID. `setval` advances each sequence to
the existing maximum, and normal PostgreSQL sequence allocation handles concurrent
inserts across replicas. Sequence gaps after failed transactions are expected and
do not indicate lost financial operations.

Integer IDs keep the supplied dataset and GraphQL contract straightforward.
They are identifiers, not authorization credentials. `SERIAL` and GraphQL `Int`
have a finite 32-bit range; a larger deployment should migrate to bigint IDs
represented as strings, or UUIDs, before exhausting that range. Later manual data
imports must also maintain the sequences.

## Balance and available

Chosen: Count completed movements in balance and subtract unresolved outgoing
holds from available funds (`src/wallet/wallet.service.ts`).

Balance is completed incoming minus completed outgoing. Failed transactions and
incoming holds do not create spendable funds. A held outgoing transaction reserves
its amount until a completed or failed child explicitly references it. A terminal
child resolves the whole reservation, releasing any unused remainder: hold #23
for 80.00 is settled by #24 for 64.50; 15.50 is not kept reserved. Failed child
#26 releases hold #25. Hold #22 still reserves 300.00.

A parent link on a completed movement records a related movement, such as a
refund; it does not remove the original posting. For Alice's account 101, balance
is 5723.68 and available is 5423.68. These semantics are explicit business
assumptions because the task does not define the complete hold lifecycle. Hold
creation, capture and release APIs are not implemented. Adding them would require
validating parent endpoints, capture limits and competing terminal transitions
under the same account-locking protocol.

## Monthly stats

Chosen: UTC calendar months and one row per month and currency, counting completed
external movements only (`src/wallet/wallet.service.ts`).

UTC makes month boundaries independent of the application host's timezone.
Transactions #11 and #21 belong to February, #45 to March, and #58 to January.
Transfers between accounts belonging to the same user do not change that user's
income or expense and are excluded from count. A refund is income in the month it
is posted; a later chargeback is expense. Earlier completed postings remain part
of their original months.

USD and EUR cannot be added meaningfully without an exchange-rate policy. The
schema therefore exposes `currency` on monthly statistics, and the README selects
it even though the task's minimal query does not. Months without relevant
completed movements are omitted. An alternative would be converted reporting
currency totals; that requires an explicit FX source, valuation time and rounding
policy, none of which the task supplies.

## Mutations and concurrency

Chosen: One database transaction per mutation, one exact request-key claim, then
account locks in ascending ID order (`src/wallet/wallet.service.ts`).

A mutation first inserts its complete idempotency key into `wallet_requests` with
`ON CONFLICT DO NOTHING`. PostgreSQL's unique index makes concurrent attempts for
that same key wait for the in-flight transaction. The subsequent receipt lookup
uses a fresh `READ COMMITTED` statement snapshot, so it can observe the winner's
committed ledger entry. Identical payloads return that receipt; different payloads
produce `IDEMPOTENCY_CONFLICT`. A rejected transaction rolls back its claim too.
The unique ledger key remains an independent final constraint.

There is no hash-derived lock identifier. The earlier 64-bit advisory-lock hash
could only cause unrelated operations to wait, rather than confuse their
receipts, but full-key claims avoid that collision concern and make contention
inspectable as ordinary database rows. The claim table intentionally has no
account foreign keys: those could acquire implicit locks before the explicit
account-locking step. Claims are retained with the ledger rather than expired on
a short TTL; expiring the financial receipt would allow a delayed retry to repeat
an operation.

Every fresh operation locks all affected accounts with `FOR NO KEY UPDATE`, ordered
by primary key, before reading available funds and inserting its single completed
ledger row. All API mutations follow the same hierarchy: one request key, then
ascending account IDs. A wait cycle between account locks cannot form under that
protocol. `NO KEY UPDATE` still conflicts with other balance-changing operations
but is compatible with foreign-key `KEY SHARE` checks; the API does not change
account primary keys. See [PostgreSQL's locking documentation](https://www.postgresql.org/docs/17/explicit-locking.html).

`READ COMMITTED` is intentional for writes: after waiting for an account lock, the
balance query gets a new snapshot that includes the previous lock holder's
committed posting. Raising isolation without revisiting snapshots and retry
behavior is not automatically safer. There are no remote calls or process-local
balance caches inside the transaction. A transfer is one row with both endpoints,
so debit and credit cannot commit separately.

The guarantee applies to writers following this protocol. Administrative SQL,
future background writers, account updates and schema changes can introduce other
lock orders. It would be inaccurate to promise that the entire database can never
deadlock. Direct ledger writes also bypass the API's sufficient-funds check.
Production database privileges must limit who can write; future writers must use
the same protocol. The sample Compose database role is not a complete production
privilege model.

## Waiting and transaction retries

Chosen: Bounded waits and at most three complete transaction attempts with jitter
(`src/prisma/transaction-retry.ts`, `src/wallet/wallet.service.ts`).

Write transactions set a 1-second lock timeout and 3-second statement timeout;
Prisma also bounds connection acquisition to 2 seconds and transaction lifetime
to 5 seconds per attempt. These settings prevent a blocked account or key from
holding requests and pool connections indefinitely. They are starting operational
values, to be tuned against measured workload and the proxy's 30-second timeout.

A confirmed deadlock, serialization failure or lock timeout permits a retry from
the beginning, after the previous attempt has rolled back. Detection uses Prisma
codes and structured PostgreSQL SQLSTATE values (`40P01`, `40001`, `55P03`), not
error-message matching. The retry includes the claim, locks, balance check and
ledger insert. Retrying just a failed statement inside an aborted transaction
would be incorrect.

Domain validation, unique violations and ambiguous network failures are not
silently retried. Exhausted contention or transaction timeouts return
`TEMPORARILY_UNAVAILABLE` with `retryable: true`; callers should retry using the
original idempotency key. A lost commit response must also be resolved by replaying
that key, rather than generating a new key. Bounded retries reduce transient
failures; they do not create an availability guarantee under sustained contention.

## Nested data in GraphQL

Chosen: Exact unique user-name lookup, SQL aggregates and bounded history inside a
`REPEATABLE READ` transaction (`src/wallet/wallet.service.ts`).

The requested user, accounts, balances, history and monthly stats must describe a
single snapshot even while the two replicas process transfers. Repeatable read
provides that snapshot without locking account rows for a normal read. Looking up
`Alice` must not accidentally return `alice`, `Alice Jr` or another partial match.

The number of SQL statements does not grow with nested resolver count. Prisma
loads the user and accounts; the service issues aggregate balance and monthly
queries, plus a bounded lateral history query. With `transactionLimit: 0`, history
is skipped. By default, up to 100 newest entries per account are returned, with a
maximum of 500; totals always cover the entire ledger. The service currently
fetches that bounded history even when the selection omits transactions unless
the caller explicitly requests a zero limit.

This avoids loading the entire ledger into TypeScript and avoids per-field N+1
queries. Aggregates still process matching ledger history, and the OR-based
history lookup may sort many matching rows before applying its limit. A large
wallet would need query-plan measurements, cursor pagination, possibly separate
incoming/outgoing index scans, and transactionally maintained balance projections.
The current model favors auditable ledger-derived values over redundant counters.

## Database initialization

Chosen: One-shot migration service gates both API replicas (`docker-compose.yml`).

Running migrations from every replica couples normal application restarts to DDL
and migration-tool availability. A separate service applies schema and sample-data
migrations before either API replica starts. Prisma's migration history tracks
completed migrations; repeated Compose startup does not reseed or reset data.
The original migrations remain unchanged, and corrective changes are new
migrations. The request-claim migration backfills keys from existing receipts.

"Exactly once" is not a property of a shell command: reliable initialization
comes from tracked migrations and a controlled release process. The Compose job
has one instance, while Prisma's migration locking/history provides additional
coordination. Outside Compose, releases must serialize schema changes and plan
compatibility with running application versions. This setup does not claim
zero-downtime rolling schema upgrades. The seeded users are demonstration data,
not a production customer-provisioning mechanism.

## Dockerfile

Chosen: Multi-stage build, pinned base image digests, a separate migration target
and a non-root runtime with production dependencies (`Dockerfile`).

The build image carries the compiler, generated client, source and Prisma CLI.
The runtime receives compiled ESM JavaScript and required production dependencies;
compiler and migration tools are omitted. Prisma's generated imports explicitly
use `.js` extensions so compiled code can run under Node without TypeScript source.
The API runs as UID 1000 and supports graceful shutdown.

The previous runtime image measured roughly 501 MiB uncompressed locally; this is
an observation for the tested architecture, not a portable size promise. First
startup includes dependency installation and compilation; later startup uses
cached layers and persisted migrations. Readiness is governed by database-backed
healthchecks, so a process starting is not treated as sufficient proof that it is
ready. The fixed 17-second probe interval can add noticeable local startup latency.
Base-image pins must be updated deliberately to receive patches.

## Template conventions

Chosen: Keep strict TypeScript, English text, port 3917, shutdown hooks and
area-specific guidance; correct unsafe or unnecessary template rules
(`.claude/skills`).

A per-process promise lock and sticky sessions do not protect an account used by
several clients or replicas. Per-replica caching likewise cannot guarantee that a
financial read sees another replica's write. Floating point is not justified by
an assumption that inputs have two decimals. Those rules were replaced with exact
money, shared database coordination and uncached balances.

The task needs one wallet service with two replicas, not a network of ledger,
statistics and gateway microservices. A modular NestJS monolith avoids distributed
coordination and unnecessary CQRS/TCP infrastructure. The generated client is
reproducible from the lockfile and schema rather than checked in. Node's test
runner with tsx exercises TypeScript without introducing a second application
architecture. The owner explicitly authorized the assistant to complete this
decision record, and the decisions skill now permits such explicit delegation.

## AI assistance and verification

Chosen: The implementation, technical rationale and automated checks were produced
with an AI coding assistant at the owner's request.

The assistant inspected the supplied template, implemented the wallet and deployment
changes, and ran local checks. The owner did not independently author this record
or manually perform those checks merely by requesting the work. Test sources and
commands are available for the client and owner to reproduce the evidence.
The GitLab pipeline configuration is present; a GitLab-hosted run has not been
performed from this workspace.

Local verification passed 8 unit tests and 14 integration tests.
Concurrency verification includes HTTP requests reaching both replicas, competing
withdrawals, conflicting payloads for a single key, full-length keys, transfers in
both directions and three-account cycles. Database tests deliberately create a
real deadlock using a reversed lock order, then check whole-transaction recovery
and rollback of partial ledger/claim inserts. Sustained lock contention is tested
for bounded failure and successful replay after release. These checks cover named
failure modes; they are not a formal proof for all future code or all loads.

## API access

Chosen: Loopback-only Compose binding by default, optional shared bearer token,
bounded documents and request bodies, and nginx rate limiting (`src/main.ts`,
`src/wallet/query-limits.ts`, `nginx.conf`).

The sample API is a trusted service interface, with account IDs supplied by its
caller. A configured bearer token grants access to all accounts; it does not
establish end-user account ownership. Anonymous loopback access keeps the requested
local launch simple. A public deployment needs identity integration, ownership
checks, HTTPS, secret management and suitably restricted database roles.

Readiness remains available without the token. Local smoke checks verified 401 for
missing or incorrect credentials and 200 for a correct token. These controls are
useful defaults, not a claim that the demonstration configuration can safely be
published as a public banking service.

## Data lifecycle

Chosen: Normal startup and shutdown preserve the database volume; integration
fixtures are isolated and cleaned up (`Makefile`, `tests/integration`).

Making `up` depend on volume deletion would silently destroy financial history.
`make down` therefore stops containers without removing the volume. A deliberate
`docker compose down -v` is a destructive local reset, not an ordinary lifecycle
step. Integration tests delete only their own fixture users, accounts, ledger
entries and request claims.

A production operator must define backups, point-in-time recovery, restore drills,
retention and database access controls. Deleting financial receipts can weaken retry guarantees; archiving must preserve
the idempotency lookup and financial audit trail. Claim-only cleanup would still
have the unique receipt as a fallback, but must be coordinated with live writers
and is not part of this implementation. The sample repository does not implement a
backup service or claim to have tested a production recovery procedure.
