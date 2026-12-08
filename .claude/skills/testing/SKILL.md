---
name: testing
description: Wallet tests and integration verification.
---

# Testing

- Keep specs in tests/, mirroring src/.
- Use the Node test runner with tsx for TypeScript tests.
- npm test runs domain tests without external services.
- npm run test:integration exercises the actual two-replica Compose stack and
  PostgreSQL constraints using isolated fixture accounts, then removes fixtures.
