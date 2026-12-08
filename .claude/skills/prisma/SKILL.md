---
name: prisma
description: Schema, migrations and client generation.
---

# Prisma

- Generate the client into src/generated/prisma during installation and Docker
  builds. Keep generated output ignored; package-lock.json pins the generator.
- Schema and seed changes use migrations. Never edit existing migrations.
- Repair sequences after explicit seed ids and enforce ledger invariants in SQL.
- One Compose migration service initializes the database before replicas start.
