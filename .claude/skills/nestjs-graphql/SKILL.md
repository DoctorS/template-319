---
name: nestjs-graphql
description: GraphQL schema and loading conventions.
---

# GraphQL

- Declare scalar types explicitly, especially integer ids and counts.
- Use a Money scalar that accepts decimal strings and serializes exact strings.
- Load a user and ledger relations in one repeatable-read transaction for a
  consistent snapshot. Keep name matching exact and case sensitive.
- Return monthly statistics grouped by month in UTC and currency.
- Bound document size, depth and transaction history returned per account.
