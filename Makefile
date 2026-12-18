# transom — one binary: Go server with the React client embedded.

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)

# The name the host-native build writes. go build takes -o verbatim, and
# Windows cannot launch a binary whose name has no .exe suffix. go env GOOS
# is the same GOOS the plain go build below targets, exported or not.
HOST_BIN = $(if $(filter windows,$(shell go env GOOS)),transom.exe,transom)

.PHONY: build build-linux build-linux-arm64 build-windows build-windows-arm64 build-all web types test lint dev demo clean

## build: build the frontend, then the binary for this machine (./transom, or ./transom.exe on Windows)
build: web
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o $(HOST_BIN) .

## build-linux: the same binary for 64-bit Linux (./transom-linux-amd64)
build-linux: web
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o transom-linux-amd64 .

## build-linux-arm64: the same binary for arm64 Linux (./transom-linux-arm64)
build-linux-arm64: web
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "$(LDFLAGS)" -o transom-linux-arm64 .

## build-windows: the same binary for 64-bit Windows (./transom-windows-amd64.exe)
build-windows: web
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o transom-windows-amd64.exe .

## build-windows-arm64: the same binary for arm64 Windows (./transom-windows-arm64.exe)
build-windows-arm64: web
	CGO_ENABLED=0 GOOS=windows GOARCH=arm64 go build -trimpath -ldflags "$(LDFLAGS)" -o transom-windows-arm64.exe .

## build-all: the release binaries, Linux and Windows, amd64 and arm64
build-all: build-linux build-linux-arm64 build-windows build-windows-arm64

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
	rm -f transom transom-linux-amd64 transom-linux-arm64 transom.exe transom-windows-amd64.exe transom-windows-arm64.exe
	find web/dist -mindepth 1 ! -name .gitkeep -delete

help:
	@sed -n 's/^## //p' Makefile
