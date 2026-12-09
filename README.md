# Wallet

NestJS + GraphQL + Prisma + PostgreSQL. Docker Compose runs two stateless API
replicas behind nginx. Kubernetes and Helm are not required.

## Run

Requires Docker with Compose v2+. Host Node.js is unnecessary for Docker startup.

```bash
make up                       # docker compose up --build
make up background=yes
make logs
make down                     # preserves the database volume
```

GraphQL: <http://localhost:3917/graphql>. Readiness: <http://localhost:3917/health>.
A one-shot migration service initializes the schema and sample data before the
replicas start. The database is not published; nginx binds to loopback by default.
`X-Replica` identifies the upstream. Use `PORT=3918 make up` to change the host port.
`docker compose down -v` deliberately destroys this project's database.

## API

POST JSON to `/graphql`. Names match exactly and case sensitively; an unknown user
returns `null`. Money is decimal text, never a JSON number. Mutation amounts must
be positive, have at most 16 integer digits and two fractional digits.

```graphql
mutation {
  deposit(accountId: 101, amount: "10.25", idempotencyKey: "deposit-example-001") { id amount status }
  withdraw(accountId: 101, amount: "5.00", idempotencyKey: "withdraw-example-001") { id amount status }
  transfer(fromAccountId: 101, toAccountId: 201, amount: "2.50", idempotencyKey: "transfer-example-001") { id amount status }
}
```

Each mutation is an independent transaction. Keys contain 8–128 letters, digits,
`.`, `_`, `:` or `-` and are globally unique. Replaying a successful request with
the same normalized amount and endpoints returns the original receipt; a changed
payload returns `IDEMPOTENCY_CONFLICT`. Rejected requests leave no receipt or claim.
Transfers require different accounts in the same currency.

Domain errors use `BAD_USER_INPUT`, `NOT_FOUND`, `INSUFFICIENT_FUNDS`,
`IDEMPOTENCY_CONFLICT` or `TEMPORARILY_UNAVAILABLE`. Inspect GraphQL `errors` even
with HTTP 200. For transient failures or a lost response, retry with the **same key**.

## Calculations and field loading

- Balance includes completed incoming minus completed outgoing movements.
- Available subtracts unresolved outgoing holds. Incoming holds and failed
  transactions are not spendable. A terminal child resolves the entire hold:
  #24 captures 64.50 against hold #23 for 80.00, releasing the unused remainder;
  failed child #26 releases hold #25. Hold #22 still reserves 300.00.
- Parent links on completed movements record refunds and related movements;
  they do not erase earlier completed postings.
- Monthly stats group completed external movements by UTC month and currency.
  Own-account transfers are excluded. Refunds count as income and chargebacks as
  expense in their posting month. Include `currency`; different currencies are
  never added together. Empty months are omitted.
- History includes all statuses, with outgoing amounts negative, ordered by
  `createdAt DESC, id DESC`. Receipts return positive amounts.

`@ResolveField` loads only requested fields. A name-only query does not load
accounts, transactions or statistics. Request-scoped DataLoader batches accounts,
balances, history and stats; its cache never survives an HTTP request. Balance and
available share one SQL result. Separate batches may observe different committed
states during concurrent writes; the entire GraphQL response is not a database
snapshot. Mutations remain atomic and protect against overdrafts.

History is limited **on its own field**: `transactions(limit: 100)`, range 0–500.
Different aliases can use different limits. Omitting transactions avoids loading
history automatically; no `transactionLimit` argument on `user` is needed. Totals
always cover the full ledger. Hold lifecycle and currency conversion mutations
are outside this API.

## Database and deployment

Amounts use `NUMERIC(18, 2)` with positive finite-value constraints. Migrations
preserve the supplied seed, repair serial sequences and add ledger indexes.
Each write claims the full idempotency key before locking affected accounts with
`FOR NO KEY UPDATE` in ascending ID order. The funds check and ledger insert share
one `READ COMMITTED` transaction. No process-local money cache or session affinity
is used. External writers must follow the same locking protocol.

Lock waits are bounded to 1 second, SQL statements to 3 seconds, connection
acquisition to 2 seconds and each transaction attempt to 5 seconds. Confirmed
aborted deadlock, serialization and lock-timeout failures retry the whole
transaction up to three total attempts with jitter. Ambiguous network failures
are not silently retried. See [DECISIONS.md](DECISIONS.md) for guarantees and limits.

The default configuration is a local demonstration with sample credentials.
Before exposing it, configure HTTPS, strong URL-safe database credentials and
`WALLET_API_TOKEN`. Requests then need `Authorization: Bearer <token>`; this shared
service token grants access to all accounts. Public end-user access needs identity
and ownership checks. Backups and restricted database roles belong to deployment.
Apollo limits expanded selections to 200; request bodies, request rate and returned
history are bounded. Production hides introspection and internal stack traces.

## Verify

Use Node.js 24 LTS (24.15+). Installation generates the ignored Prisma client from
the locked generator version. The Docker runtime uses compiled code as a non-root
user; development and migration tools live in separate build stages.

```bash
npm ci
npm run lint
npm test
npm run build
docker compose -f docker-compose.yml -f docker-compose.test.yml up --build -d --wait
npm run test:integration
```

Tests exercise exact amounts, both replicas, holds, idempotency, overdrafts,
opposite-direction and cyclic transfers, actual deadlock recovery and lock waits.
Resolver tests inspect SQL calls to verify selective loading and batching, including
aliases, fragments and directives. Fixtures are removed; sample users are untouched.
The sample assertions assume you have not changed those users with manual mutations.

Integration defaults: `API_URL=http://localhost:3917/graphql` and
`TEST_DATABASE_URL=postgresql://wallet:wallet_local_only@localhost:55432/wallet`.
Override these and `WALLET_API_TOKEN` as needed. Restore the normal configuration
with `docker compose up -d --wait` to remove the test database port mapping.
GitLab CI requires a runner with privileged Docker in Docker. Its hosted execution
has not been verified here. Implementation and documentation are AI-assisted.

## Recorded queries

Executed against the supplied sample data for Alice, Bob and Charlie. Monthly
`currency` is included to distinguish entries for the same month.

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
    monthlyStats { month currency income expense count }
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
            {"amount": "-9.97", "createdAt": "2026-12-01T08:00:00.000Z"},
            {"amount": "200.00", "createdAt": "2026-04-01T12:00:00.000Z"},
            {"amount": "500.00", "createdAt": "2026-03-20T12:00:00.000Z"},
            {"amount": "2500.10", "createdAt": "2026-03-12T09:00:00.000Z"},
            {"amount": "1000.00", "createdAt": "2026-03-10T10:00:00.000Z"},
            {"amount": "-25.00", "createdAt": "2026-03-09T10:00:00.000Z"},
            {"amount": "-25.00", "createdAt": "2026-03-08T10:00:00.000Z"},
            {"amount": "-64.50", "createdAt": "2026-03-07T10:00:00.000Z"},
            {"amount": "-80.00", "createdAt": "2026-03-06T10:00:00.000Z"},
            {"amount": "-300.00", "createdAt": "2026-03-05T10:00:00.000Z"},
            {"amount": "100.00", "createdAt": "2026-02-28T22:00:00.000Z"},
            {"amount": "-1100.00", "createdAt": "2026-02-20T12:00:00.000Z"},
            {"amount": "75.25", "createdAt": "2026-02-15T10:00:00.000Z"},
            {"amount": "-150.00", "createdAt": "2026-02-14T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-02-12T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-02-11T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-02-10T10:00:00.000Z"},
            {"amount": "49.99", "createdAt": "2026-02-03T11:00:00.000Z"},
            {"amount": "-12.34", "createdAt": "2026-02-01T04:30:00.000Z"},
            {"amount": "0.30", "createdAt": "2026-02-01T00:00:00.000Z"},
            {"amount": "-20.00", "createdAt": "2026-01-31T23:59:59.999Z"},
            {"amount": "50.00", "createdAt": "2026-01-25T11:00:00.000Z"},
            {"amount": "-199.99", "createdAt": "2026-01-20T14:00:00.000Z"},
            {"amount": "2500.10", "createdAt": "2026-01-15T09:00:00.000Z"},
            {"amount": "-1000.00", "createdAt": "2026-01-10T12:00:00.000Z"},
            {"amount": "-45.67", "createdAt": "2026-01-06T03:00:00.000Z"},
            {"amount": "-45.67", "createdAt": "2026-01-05T18:00:00.000Z"},
            {"amount": "0.20", "createdAt": "2026-01-02T10:05:00.000Z"},
            {"amount": "0.10", "createdAt": "2026-01-02T10:00:00.000Z"},
            {"amount": "2500.10", "createdAt": "2025-12-15T09:00:00.000Z"}
          ]
        },
        {
          "currency": "USD",
          "balance": "501.23",
          "available": "301.23",
          "transactions": [
            {"amount": "-200.00", "createdAt": "2026-04-01T12:00:00.000Z"},
            {"amount": "-500.00", "createdAt": "2026-03-20T12:00:00.000Z"},
            {"amount": "1.23", "createdAt": "2026-02-01T00:00:01.000Z"},
            {"amount": "1000.00", "createdAt": "2026-01-10T12:00:00.000Z"}
          ]
        },
        {
          "currency": "EUR",
          "balance": "972.62",
          "available": "972.62",
          "transactions": [
            {"amount": "-500.00", "createdAt": "2026-04-02T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-26T10:00:00.000Z"},
            {"amount": "0.70", "createdAt": "2026-03-25T10:00:00.000Z"},
            {"amount": "19.99", "createdAt": "2026-03-03T10:00:00.000Z"},
            {"amount": "-19.99", "createdAt": "2026-02-24T10:00:00.000Z"},
            {"amount": "-19.99", "createdAt": "2026-02-23T10:00:00.000Z"},
            {"amount": "-19.99", "createdAt": "2026-02-22T10:00:00.000Z"},
            {"amount": "1012.00", "createdAt": "2026-02-20T12:00:00.000Z"}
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
        {"month": "2025-12", "currency": "USD", "income": "2500.10", "expense": "0.00", "count": 1},
        {"month": "2026-01", "currency": "USD", "income": "2550.40", "expense": "265.66", "count": 7},
        {"month": "2026-02", "currency": "EUR", "income": "1012.00", "expense": "59.97", "count": 4},
        {"month": "2026-02", "currency": "USD", "income": "226.77", "expense": "1212.33", "count": 10},
        {"month": "2026-03", "currency": "EUR", "income": "20.69", "expense": "0.10", "count": 3},
        {"month": "2026-03", "currency": "USD", "income": "2500.10", "expense": "64.50", "count": 2},
        {"month": "2026-12", "currency": "USD", "income": "0.00", "expense": "9.97", "count": 1}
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
            {"amount": "-400.00", "createdAt": "2026-04-20T10:00:00.000Z"},
            {"amount": "400.00", "createdAt": "2026-04-05T10:00:00.000Z"},
            {"amount": "10.00", "createdAt": "2026-03-19T10:00:00.000Z"},
            {"amount": "-60.00", "createdAt": "2026-03-18T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-17T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-16T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-15T10:00:00.000Z"},
            {"amount": "-400.00", "createdAt": "2026-03-10T10:00:00.000Z"},
            {"amount": "-88.88", "createdAt": "2026-03-01T07:59:59.999Z"},
            {"amount": "-500.00", "createdAt": "2026-02-18T12:00:00.000Z"},
            {"amount": "-75.25", "createdAt": "2026-02-15T10:00:00.000Z"},
            {"amount": "150.00", "createdAt": "2026-02-14T10:00:00.000Z"},
            {"amount": "125.00", "createdAt": "2026-02-02T10:00:00.000Z"},
            {"amount": "-250.00", "createdAt": "2026-01-20T10:00:00.000Z"},
            {"amount": "1800.00", "createdAt": "2026-01-15T09:00:00.000Z"}
          ]
        },
        {
          "currency": "EUR",
          "balance": "309.40",
          "available": "309.40",
          "transactions": [
            {"amount": "0.10", "createdAt": "2026-03-26T10:00:00.000Z"},
            {"amount": "-0.70", "createdAt": "2026-03-25T10:00:00.000Z"},
            {"amount": "50.00", "createdAt": "2026-03-01T10:00:00.000Z"},
            {"amount": "-200.00", "createdAt": "2026-02-19T10:00:00.000Z"},
            {"amount": "460.00", "createdAt": "2026-02-18T12:00:00.000Z"}
          ]
        },
        {
          "currency": "EUR",
          "balance": "150.00",
          "available": "116.67",
          "transactions": [
            {"amount": "100.00", "createdAt": "2026-03-04T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-03-02T10:00:00.000Z"},
            {"amount": "-50.00", "createdAt": "2026-03-01T10:00:00.000Z"},
            {"amount": "200.00", "createdAt": "2026-02-19T10:00:00.000Z"}
          ]
        }
      ],
      "monthlyStats": [
        {"month": "2026-01", "currency": "USD", "income": "1800.00", "expense": "250.00", "count": 2},
        {"month": "2026-02", "currency": "EUR", "income": "460.00", "expense": "0.00", "count": 1},
        {"month": "2026-02", "currency": "USD", "income": "125.00", "expense": "575.25", "count": 3},
        {"month": "2026-03", "currency": "EUR", "income": "0.10", "expense": "0.70", "count": 2},
        {"month": "2026-03", "currency": "USD", "income": "10.00", "expense": "489.18", "count": 6},
        {"month": "2026-04", "currency": "USD", "income": "400.00", "expense": "400.00", "count": 2}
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
            {"amount": "-5000.00", "createdAt": "2026-03-03T10:00:00.000Z"},
            {"amount": "120.00", "createdAt": "2026-03-02T10:00:00.000Z"},
            {"amount": "-120.00", "createdAt": "2026-02-06T10:00:00.000Z"},
            {"amount": "-120.00", "createdAt": "2026-02-05T10:00:00.000Z"},
            {"amount": "-125.00", "createdAt": "2026-02-02T10:00:00.000Z"},
            {"amount": "-77.77", "createdAt": "2026-01-22T10:00:00.000Z"},
            {"amount": "250.00", "createdAt": "2026-01-20T10:00:00.000Z"},
            {"amount": "1000.00", "createdAt": "2026-01-01T01:00:00.000Z"}
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": [
            {"amount": "300.00", "createdAt": "2026-03-05T10:00:00.000Z"},
            {"amount": "300.00", "createdAt": "2026-03-04T10:00:00.000Z"}
          ]
        }
      ],
      "monthlyStats": [
        {"month": "2026-01", "currency": "USD", "income": "1250.00", "expense": "77.77", "count": 3},
        {"month": "2026-02", "currency": "USD", "income": "0.00", "expense": "245.00", "count": 2},
        {"month": "2026-03", "currency": "USD", "income": "120.00", "expense": "0.00", "count": 1}
      ]
    }
  }
}
```

</details>
