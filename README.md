# Wallet

NestJS, GraphQL, Prisma and PostgreSQL wallet API. Docker Compose starts a
migration job, **two stateless API replicas**, and nginx on a single endpoint.
Kubernetes and Helm are not required.

## Run

Requires Docker Engine with Docker Compose v2 or newer. Host Node.js is unnecessary
for running the service.

```bash
make up
# Equivalent:
docker compose up --build
```

GraphQL: <http://localhost:3917/graphql>. Readiness: <http://localhost:3917/health>.
The migration job creates the schema and loads the supplied sample data once.
nginx starts after both API replicas pass their database-backed healthchecks.
`X-Replica` in HTTP responses identifies the upstream that handled the request.

```bash
make up background=yes
make logs
docker compose ps
make down
```

Startup, `make down`, and subsequent restarts preserve the database volume.
`docker compose down -v` deliberately destroys this project's database.
The API and database use an isolated Compose network; the database has no
published port in the normal configuration. Only nginx is published, on loopback.
Change the host port with `PORT=3918 docker compose up --build`.

## API

Send POST requests with `Content-Type: application/json` to `/graphql`.

```bash
curl http://localhost:3917/graphql \
  -H 'Content-Type: application/json' \
  --data '{"query":"{ user(name: \"Alice\") { name accounts { id currency balance available } } }"}'
```

Money inputs and outputs are **decimal strings**, such as `"10.25"`, never JSON
floating point values. Inputs must be positive, have at most two fractional digits
and at most 16 integer digits. Numeric GraphQL literals are rejected. IDs are
positive GraphQL integers. Names are exact and case sensitive: `Alice`, `alice`
and `Alice Jr` identify different users; an unknown name returns `null`.

```graphql
mutation Deposit {
  deposit(accountId: 101, amount: "10.25", idempotencyKey: "deposit-example-001") {
    id amount status accountFromId accountToId createdAt
  }
}

mutation Withdraw {
  withdraw(accountId: 101, amount: "5.00", idempotencyKey: "withdraw-example-001") {
    id amount status
  }
}

mutation Transfer {
  transfer(fromAccountId: 101, toAccountId: 201, amount: "2.50", idempotencyKey: "transfer-example-001") {
    id amount status
  }
}
```

Every mutation requires a globally unique idempotency key (8–128 letters, digits,
`.`, `_`, `:` or `-`). Replaying the same operation returns the original receipt.
Reusing a key with different accounts, operation or amount returns
`IDEMPOTENCY_CONFLICT`. Equivalent amounts (`"1"` and `"1.00"`) are the same payload.
Rejected operations create no ledger row or permanent idempotency record, so a
retry after funds arrive can succeed. Transfers must use different accounts with
the same currency; currency conversion is outside this API.

Domain errors have GraphQL extension codes: `BAD_USER_INPUT`, `NOT_FOUND`,
`INSUFFICIENT_FUNDS`, `IDEMPOTENCY_CONFLICT`, and `TEMPORARILY_UNAVAILABLE`.
The latter includes `retryable: true` when contention or transaction limits prevent
completion; retry using the original idempotency key. GraphQL domain errors generally
use HTTP 200; callers must inspect `errors`. Unexpected errors have a generic
message and no stack trace. A client can safely retry an interrupted mutation
using its original key.

## Ledger semantics

- `balance`: completed incoming amounts minus completed outgoing amounts.
- `available`: balance minus unresolved **outgoing** holds. Incoming holds and
  failed movements do not create spendable funds.
- A held transaction is resolved when a completed or failed child references it.
  The full reservation is released, including any uncaptured remainder. For
  example, hold #23 for 80.00 is settled by #24 for 64.50; no 15.50 remains held.
  Hold #25 is released by failed child #26. Hold #22 still reserves 300.00.
- Parent links on completed movements describe refunds and subsequent movements;
  they do not erase the original completed movement. A refund adds income in its
  own posting month; a later chargeback adds expense.
- Transaction history uses the account's perspective: incoming is positive and
  outgoing negative. It includes all statuses; `balance` does not sum failed or
  held history entries. Mutation receipts always return a positive amount.
- History is ordered by `createdAt DESC, id DESC`. `user(transactionLimit: 100)`
  returns at most 100 entries **per account** by default; allowed range is 0–500.
  Use `transactionLimit: 0` for balances and statistics only. Balances and stats
  always cover the entire ledger, independently of this history limit.

Monthly statistics group completed external movements by **UTC calendar month
and currency**. Transfers between accounts owned by the same user contribute
neither income, expense nor count. Refunds count as incoming movements; chargebacks
count as outgoing movements. `count` is the number of included ledger rows.
Months without completed external movements are omitted. Include `currency` when
selecting monthly stats: currencies cannot be meaningfully added without an FX
policy. Alice's USD and EUR entries for the same month are separate rows.

Examples of timezone boundaries: transaction #11 belongs to February in UTC,
#21 also belongs to February, #45 belongs to March, and #58 belongs to January.
Unlinked failed incoming transaction #65 does not resolve hold #64; incoming
holds have no effect on available funds either way.

## Concurrency and data integrity

Each mutation claims its complete idempotency key through a unique insert into
`wallet_requests`, checks for a replay, then locks affected account rows in ascending
ID order with `FOR NO KEY UPDATE`. No hash-based lock identifiers are used. The available-funds check and single completed ledger insertion run in
the same `READ COMMITTED` database transaction. Concurrent operations against the
same account serialize across replicas. Transfers lock both endpoints in the same
order; there is no intermediate debit or credit to expose or roll back separately.
No process-local balance cache or sticky-session assumption is involved.

The database waits at most 1 second for a lock and 3 seconds per SQL statement;
Prisma bounds transaction acquisition to 2 seconds and lifetime to 5 seconds per
attempt. Confirmed deadlock, serialization and lock-timeout failures retry the
whole aborted transaction up to three total attempts with jitter. Domain errors,
unique violations and uncertain network failures are not automatically retried.
After exhausted contention, callers receive `TEMPORARILY_UNAVAILABLE`. External
writers can introduce other lock orders, so a universal absence of deadlocks is
not promised. Request claims and receipts commit or roll back together; retain
them for the entire supported retry horizon.

Queries use one `REPEATABLE READ` transaction. Account balances, bounded history,
and currency-specific monthly stats see a consistent database snapshot. SQL
aggregates compute money in PostgreSQL; history uses a bounded lateral query per
account. The read path has a constant number of SQL statements, rather than a
resolver query for every nested row. For users without accounts, it returns an
empty wallet immediately. Financial history is not copied into application memory
to calculate totals. Very large ledgers would need further work on SQL plans,
materialized balances and cursor pagination beyond the bounded recent history.

The corrective migration preserves the original migrations, converts `Float`
amounts to `NUMERIC(18, 2)`, adds indexes and integrity constraints, and repairs
sequences after explicit seed IDs. A further migration adds exact-key request
claims and excludes `NUMERIC NaN` from the positive-amount constraint. There can be several accounts in one currency
for a user; this is intentional in the supplied dataset. Ledger endpoint deletion
is restricted so historical balances cannot silently change.

Only the API mutation path provides the account-locking protocol; other database
writers must use the same protocol. The API does not expose hold creation,
capture/release, refunds, user creation or currency conversion mutations.

## Deployment scope

The default Compose configuration is a local demonstration with sample users and
local database credentials. For an accessible deployment, set a strong
`POSTGRES_PASSWORD`, a long random `WALLET_API_TOKEN`, and configure HTTPS at the
edge. Percent-encode database password characters in the connection URL, or use
URL-safe random passwords with this Compose interpolation.

When `WALLET_API_TOKEN` is configured, every GraphQL request must include
`Authorization: Bearer <token>`; readiness stays accessible inside the deployment.
This is a trusted service API: the token grants access to all wallet accounts.
Public end-user access needs identity integration and account ownership checks.
TLS termination, secret distribution, database backups and operational monitoring
belong to the deployment environment. Do not publish the sample configuration as
a public wallet service.

nginx bounds request size and request rate. The API additionally rejects HTTP
batching, excessive GraphQL depth and expanded field counts, and bodies above
32 KB. Production disables schema introspection and stack traces. The runtime
runs as the unprivileged `node` user with development tools removed. Migration
binaries live in the separate build-stage migration image. Base images are pinned
by digest; update pins deliberately to pick up patches.

## Verification

For development, use a supported Node.js version (24.15+; the container uses Node
24 LTS). `npm ci` generates the Prisma client using the locked generator version.
Generated output is ignored. Both TypeScript compilation and the runtime use ESM
`.js` import extensions, including inside the generated client.

```bash
npm ci
npm run lint
npm test
npm run build

# Enable loopback database access only for integration tests:
docker compose -f docker-compose.yml -f docker-compose.test.yml up --build -d --wait
npm run test:integration
```

Integration tests verify the sample users, timezone boundaries, settled and
unresolved holds, multiple currencies, database constraints, parallel withdrawals,
concurrent idempotent retries and opposite-direction transfers. They assert that
requests reach at least two different upstream replicas. Test-created users and
ledger rows are removed afterward; sample accounts are not modified. The test
suite assumes the sample data has not been changed by manual mutation examples.

Defaults for integration tests:

```text
API_URL=http://localhost:3917/graphql
TEST_DATABASE_URL=postgresql://wallet:wallet_local_only@localhost:55432/wallet
```

Override these environment variables, plus `WALLET_API_TOKEN`, when necessary.
`TEST_DB_PORT` changes the published test database port. Restore the normal
configuration afterward with `docker compose up -d --wait`; this removes the test
port mapping without deleting data.

The GitLab pipeline runs lint, unit tests and compilation, then builds and tests
the Compose stack. Its integration job requires a runner with privileged Docker
in Docker enabled. CI uses an isolated disposable database volume. The pipeline
configuration is provided; execution on a GitLab runner must be verified there.

Local verification on 2026-12-08 passed: lint, compilation, 8 unit tests and
14 integration tests on the runtime image. The database audit additionally tests
actual deadlock recovery, bounded lock waits, conflicting payloads under one key,
three-account transfer cycles and raw-SQL rejection of `NaN`. A separate bearer-token smoke
check returned 401 for missing/incorrect credentials and 200 for correct
credentials; readiness remained available. Repeated startup preserved sample data.
GitLab-hosted CI has not been executed in this workspace.

## Design decisions and AI assistance

[`DECISIONS.md`](DECISIONS.md) contains completed technical rationale, alternatives,
concurrency guarantees and practical limits. The owner explicitly delegated both
implementation and documentation to an AI coding assistant. The record discloses
that authorship; it does not imply independent human verification.

## Recorded sample queries

The following responses are captured from the running Compose stack against the
original sample data. The query includes the requested fields plus `currency` on
monthly stats to distinguish USD, EUR and GBP. Replace `$name` with Alice, Bob or
Charlie. Transaction arrays are newest first; none of these wallets exceed the
default history limit.

```graphql
query Wallet($name: String!) {
  user(name: $name) {
    name
    accounts {
      currency
      balance
      available
      transactions { amount createdAt }
    }
    monthlyStats {
      month
      currency
      income
      expense
      count
    }
  }
}
```

### Alice

<details>
<summary>Executed GraphQL response</summary>

```json
{
  "data": {
    "user": {
      "name": "Alice",
      "accounts": [
        {
          "currency": "USD",
          "balance": "5723.68",
          "available": "5423.68",
          "transactions": [
            {
              "amount": "-9.97",
              "createdAt": "2026-12-01T08:00:00.000Z"
            },
            {
              "amount": "200.00",
              "createdAt": "2026-04-01T12:00:00.000Z"
            },
            {
              "amount": "500.00",
              "createdAt": "2026-03-20T12:00:00.000Z"
            },
            {
              "amount": "2500.10",
              "createdAt": "2026-03-12T09:00:00.000Z"
            },
            {
              "amount": "1000.00",
              "createdAt": "2026-03-10T10:00:00.000Z"
            },
            {
              "amount": "-25.00",
              "createdAt": "2026-03-09T10:00:00.000Z"
            },
            {
              "amount": "-25.00",
              "createdAt": "2026-03-08T10:00:00.000Z"
            },
            {
              "amount": "-64.50",
              "createdAt": "2026-03-07T10:00:00.000Z"
            },
            {
              "amount": "-80.00",
              "createdAt": "2026-03-06T10:00:00.000Z"
            },
            {
              "amount": "-300.00",
              "createdAt": "2026-03-05T10:00:00.000Z"
            },
            {
              "amount": "100.00",
              "createdAt": "2026-02-28T22:00:00.000Z"
            },
            {
              "amount": "-1100.00",
              "createdAt": "2026-02-20T12:00:00.000Z"
            },
            {
              "amount": "75.25",
              "createdAt": "2026-02-15T10:00:00.000Z"
            },
            {
              "amount": "-150.00",
              "createdAt": "2026-02-14T10:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-02-12T10:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-02-11T10:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-02-10T10:00:00.000Z"
            },
            {
              "amount": "49.99",
              "createdAt": "2026-02-03T11:00:00.000Z"
            },
            {
              "amount": "-12.34",
              "createdAt": "2026-02-01T04:30:00.000Z"
            },
            {
              "amount": "0.30",
              "createdAt": "2026-02-01T00:00:00.000Z"
            },
            {
              "amount": "-20.00",
              "createdAt": "2026-01-31T23:59:59.999Z"
            },
            {
              "amount": "50.00",
              "createdAt": "2026-01-25T11:00:00.000Z"
            },
            {
              "amount": "-199.99",
              "createdAt": "2026-01-20T14:00:00.000Z"
            },
            {
              "amount": "2500.10",
              "createdAt": "2026-01-15T09:00:00.000Z"
            },
            {
              "amount": "-1000.00",
              "createdAt": "2026-01-10T12:00:00.000Z"
            },
            {
              "amount": "-45.67",
              "createdAt": "2026-01-06T03:00:00.000Z"
            },
            {
              "amount": "-45.67",
              "createdAt": "2026-01-05T18:00:00.000Z"
            },
            {
              "amount": "0.20",
              "createdAt": "2026-01-02T10:05:00.000Z"
            },
            {
              "amount": "0.10",
              "createdAt": "2026-01-02T10:00:00.000Z"
            },
            {
              "amount": "2500.10",
              "createdAt": "2025-12-15T09:00:00.000Z"
            }
          ]
        },
        {
          "currency": "USD",
          "balance": "501.23",
          "available": "301.23",
          "transactions": [
            {
              "amount": "-200.00",
              "createdAt": "2026-04-01T12:00:00.000Z"
            },
            {
              "amount": "-500.00",
              "createdAt": "2026-03-20T12:00:00.000Z"
            },
            {
              "amount": "1.23",
              "createdAt": "2026-02-01T00:00:01.000Z"
            },
            {
              "amount": "1000.00",
              "createdAt": "2026-01-10T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "972.62",
          "available": "972.62",
          "transactions": [
            {
              "amount": "-500.00",
              "createdAt": "2026-04-02T10:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-26T10:00:00.000Z"
            },
            {
              "amount": "0.70",
              "createdAt": "2026-03-25T10:00:00.000Z"
            },
            {
              "amount": "19.99",
              "createdAt": "2026-03-03T10:00:00.000Z"
            },
            {
              "amount": "-19.99",
              "createdAt": "2026-02-24T10:00:00.000Z"
            },
            {
              "amount": "-19.99",
              "createdAt": "2026-02-23T10:00:00.000Z"
            },
            {
              "amount": "-19.99",
              "createdAt": "2026-02-22T10:00:00.000Z"
            },
            {
              "amount": "1012.00",
              "createdAt": "2026-02-20T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": []
        }
      ],
      "monthlyStats": [
        {
          "month": "2025-12",
          "currency": "USD",
          "income": "2500.10",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-01",
          "currency": "USD",
          "income": "2550.40",
          "expense": "265.66",
          "count": 7
        },
        {
          "month": "2026-02",
          "currency": "EUR",
          "income": "1012.00",
          "expense": "59.97",
          "count": 4
        },
        {
          "month": "2026-02",
          "currency": "USD",
          "income": "226.77",
          "expense": "1212.33",
          "count": 10
        },
        {
          "month": "2026-03",
          "currency": "EUR",
          "income": "20.69",
          "expense": "0.10",
          "count": 3
        },
        {
          "month": "2026-03",
          "currency": "USD",
          "income": "2500.10",
          "expense": "64.50",
          "count": 2
        },
        {
          "month": "2026-12",
          "currency": "USD",
          "income": "0.00",
          "expense": "9.97",
          "count": 1
        }
      ]
    }
  }
}
```

</details>

### Bob

<details>
<summary>Executed GraphQL response</summary>

```json
{
  "data": {
    "user": {
      "name": "Bob",
      "accounts": [
        {
          "currency": "USD",
          "balance": "620.57",
          "available": "560.57",
          "transactions": [
            {
              "amount": "-400.00",
              "createdAt": "2026-04-20T10:00:00.000Z"
            },
            {
              "amount": "400.00",
              "createdAt": "2026-04-05T10:00:00.000Z"
            },
            {
              "amount": "10.00",
              "createdAt": "2026-03-19T10:00:00.000Z"
            },
            {
              "amount": "-60.00",
              "createdAt": "2026-03-18T10:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-17T10:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-16T10:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-15T10:00:00.000Z"
            },
            {
              "amount": "-400.00",
              "createdAt": "2026-03-10T10:00:00.000Z"
            },
            {
              "amount": "-88.88",
              "createdAt": "2026-03-01T07:59:59.999Z"
            },
            {
              "amount": "-500.00",
              "createdAt": "2026-02-18T12:00:00.000Z"
            },
            {
              "amount": "-75.25",
              "createdAt": "2026-02-15T10:00:00.000Z"
            },
            {
              "amount": "150.00",
              "createdAt": "2026-02-14T10:00:00.000Z"
            },
            {
              "amount": "125.00",
              "createdAt": "2026-02-02T10:00:00.000Z"
            },
            {
              "amount": "-250.00",
              "createdAt": "2026-01-20T10:00:00.000Z"
            },
            {
              "amount": "1800.00",
              "createdAt": "2026-01-15T09:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "309.40",
          "available": "309.40",
          "transactions": [
            {
              "amount": "0.10",
              "createdAt": "2026-03-26T10:00:00.000Z"
            },
            {
              "amount": "-0.70",
              "createdAt": "2026-03-25T10:00:00.000Z"
            },
            {
              "amount": "50.00",
              "createdAt": "2026-03-01T10:00:00.000Z"
            },
            {
              "amount": "-200.00",
              "createdAt": "2026-02-19T10:00:00.000Z"
            },
            {
              "amount": "460.00",
              "createdAt": "2026-02-18T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "150.00",
          "available": "116.67",
          "transactions": [
            {
              "amount": "100.00",
              "createdAt": "2026-03-04T10:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-03-02T10:00:00.000Z"
            },
            {
              "amount": "-50.00",
              "createdAt": "2026-03-01T10:00:00.000Z"
            },
            {
              "amount": "200.00",
              "createdAt": "2026-02-19T10:00:00.000Z"
            }
          ]
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-01",
          "currency": "USD",
          "income": "1800.00",
          "expense": "250.00",
          "count": 2
        },
        {
          "month": "2026-02",
          "currency": "EUR",
          "income": "460.00",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-02",
          "currency": "USD",
          "income": "125.00",
          "expense": "575.25",
          "count": 3
        },
        {
          "month": "2026-03",
          "currency": "EUR",
          "income": "0.10",
          "expense": "0.70",
          "count": 2
        },
        {
          "month": "2026-03",
          "currency": "USD",
          "income": "10.00",
          "expense": "489.18",
          "count": 6
        },
        {
          "month": "2026-04",
          "currency": "USD",
          "income": "400.00",
          "expense": "400.00",
          "count": 2
        }
      ]
    }
  }
}
```

</details>

### Charlie

<details>
<summary>Executed GraphQL response</summary>

```json
{
  "data": {
    "user": {
      "name": "Charlie",
      "accounts": [
        {
          "currency": "USD",
          "balance": "1047.23",
          "available": "1047.23",
          "transactions": [
            {
              "amount": "-5000.00",
              "createdAt": "2026-03-03T10:00:00.000Z"
            },
            {
              "amount": "120.00",
              "createdAt": "2026-03-02T10:00:00.000Z"
            },
            {
              "amount": "-120.00",
              "createdAt": "2026-02-06T10:00:00.000Z"
            },
            {
              "amount": "-120.00",
              "createdAt": "2026-02-05T10:00:00.000Z"
            },
            {
              "amount": "-125.00",
              "createdAt": "2026-02-02T10:00:00.000Z"
            },
            {
              "amount": "-77.77",
              "createdAt": "2026-01-22T10:00:00.000Z"
            },
            {
              "amount": "250.00",
              "createdAt": "2026-01-20T10:00:00.000Z"
            },
            {
              "amount": "1000.00",
              "createdAt": "2026-01-01T01:00:00.000Z"
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": [
            {
              "amount": "300.00",
              "createdAt": "2026-03-05T10:00:00.000Z"
            },
            {
              "amount": "300.00",
              "createdAt": "2026-03-04T10:00:00.000Z"
            }
          ]
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-01",
          "currency": "USD",
          "income": "1250.00",
          "expense": "77.77",
          "count": 3
        },
        {
          "month": "2026-02",
          "currency": "USD",
          "income": "0.00",
          "expense": "245.00",
          "count": 2
        },
        {
          "month": "2026-03",
          "currency": "USD",
          "income": "120.00",
          "expense": "0.00",
          "count": 1
        }
      ]
    }
  }
}
```

</details>
