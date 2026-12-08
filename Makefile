.PHONY: up down logs check

up:
	docker compose up --build $(if $(filter yes,$(background)),-d,)

down:
	docker compose down

logs:
	docker compose logs -f

check:
	npm run lint
	npm test
	npm run build
