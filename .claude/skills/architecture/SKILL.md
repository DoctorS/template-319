---
name: architecture
description: Application structure for the wallet API.
---

# Architecture

- Use a modular NestJS monolith: `src/wallet` owns the wallet domain and
  `src/prisma` owns the database connection.
- Run two identical stateless application replicas behind nginx.
- Keep resolvers thin and money calculations in independently testable functions.
- Do not introduce TCP microservices or CQRS without a demonstrated requirement.
