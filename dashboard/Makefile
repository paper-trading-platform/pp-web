.PHONY: test lint generate-api build image deps test-e2e test-nginx

# Node comes from .nvmrc (the current LTS, ADR-004). npm ci installs exactly what package-lock.json says.
deps:
	npm ci

test: deps
	npx ng test --watch=false

lint: deps
	npx ng lint
	npx prettier --check "src/**/*.{ts,html,css}" "*.json" "*.js" "*.ts"

# Regenerates src/app/api/ from the OpenAPI files of the contracts release pinned in ../contracts.version (an umbrella tag, such as
# contracts/v0.4.0). The generated code is committed, so a contract bump shows up as a diff; it is never edited by hand.
generate-api: deps
	rm -rf .contracts src/app/api
	mkdir -p .contracts
	git -C ../.. archive "$$(tr -d '\r\n' < ../contracts.version)" contracts/openapi | tar -x -C .contracts
	npx openapi-ts
	npx prettier --write "src/app/api/**/*.ts" > /dev/null

build: deps
	npx ng build

image:
	docker build -t pp/dashboard:dev .

# Real-browser checks (E11.10) against the running compose stack (`make -C ../../deploy up-app`). Not part of `make test`.
# DASHBOARD_URL and CHROMIUM_PATH can be set (defaults: http://localhost:8088 and /usr/bin/chromium-browser).
test-e2e: deps
	node e2e/gateway.e2e.mjs
	E2E_RESTART_STREAM=$${E2E_RESTART_STREAM:-1} node e2e/stream.e2e.mjs
	node e2e/watchlist.e2e.mjs

# The nginx rules of the image (E11.10) against a stand-in gateway; needs Docker and `make image`, not the stack.
test-nginx:
	sh e2e/nginx-xff.sh
