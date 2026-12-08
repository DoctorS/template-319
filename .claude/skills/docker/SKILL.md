---
name: docker
description: Docker and Compose conventions.
---

# Docker

- Pin image versions, build with npm ci, and run the API as a non-root user.
- Run migrations in a separate one-shot Compose service before starting replicas.
- Use two app replicas without session affinity; correctness lives in PostgreSQL.
- Expose only nginx on port 3917, bind to localhost by default.
- Healthchecks use interval 17s, timeout 5s and retries 3.
- make up and make down preserve data. Volume removal requires an explicit command.
