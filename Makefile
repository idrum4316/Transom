# transom — one binary: Go server with the React client embedded.

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)

.PHONY: build web types test lint dev demo clean

## build: build the frontend, then the binary with it embedded (./transom)
build: web
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o transom .

## web: build the frontend into web/dist
web: types web/node_modules
	cd web && npm run build

## types: regenerate web/src/api/types.ts from the Go API types
types:
	go test ./internal/server -run '^TestTypeScript$$' -update

web/node_modules: web/package.json web/package-lock.json
	cd web && npm ci
	@touch $@

## test: run the Go and frontend tests
test: web/node_modules
	go vet ./...
	go test ./...
	cd web && npm test

## lint: type-check and lint the frontend
lint: web/node_modules
	cd web && npm run typecheck && npm run lint

## dev: API on :7420 and the Vite dev server on :5173, with hot reload.
##      Opens the repository in REPO (default: this one).
REPO ?= .
dev: web/node_modules
	@trap 'kill 0' INT TERM EXIT; \
	go run . -no-auth -addr 127.0.0.1:7420 $(REPO) & \
	(cd web && npm run dev) & \
	wait

## demo: create a sample repository in /tmp/transom-demo to try things on
demo:
	scripts/demo-repo.sh /tmp/transom-demo

## clean: remove build output
clean:
	rm -f transom
	find web/dist -mindepth 1 ! -name .gitkeep -delete

help:
	@sed -n 's/^## //p' Makefile
