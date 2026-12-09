---
name: nestjs-graphql
description: GraphQL schema and loading conventions.
---

# GraphQL

- Declare scalar types explicitly, especially integer ids and counts.
- Use a Money scalar that accepts decimal strings and serializes exact strings.
- Use @ResolveField and @Parent for nested data, with request-scoped DataLoader
  batching. Let GraphQL handle selections, aliases, fragments and directives.
- Keep name matching exact and case sensitive. Balance and available share one
  SQL result per account within a request; writes remain atomic transactions.
- Return monthly statistics grouped by month in UTC and currency.
- Use Apollo maxRecursiveSelections and request body limits instead of custom
  AST traversal. Bound history with transactions(limit: 100), at most 500.
