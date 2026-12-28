GO ?= $(shell command -v go 2>/dev/null || echo /home/anditakf/.goenv/versions/1.27.4/bin/go)
COMPOSE ?= $(shell if command -v podman >/dev/null 2>&1; then echo "podman compose"; else echo "docker compose"; fi)
VERSION ?= $(shell git describe --tags --exact-match 2>/dev/null || tr -d '[:space:]' < VERSION 2>/dev/null || echo dev)
BIN_DIR := bin
BINARY := $(BIN_DIR)/kanban-server

.PHONY: build build-client build-server test test-client test-server lint dev-db version clean

build: build-client build-server

build-client:
	VITE_APP_VERSION=$(VERSION) npm --prefix client run build
	rm -rf server/internal/web/dist
	mkdir -p server/internal/web/dist
	cp -R client/dist/. server/internal/web/dist/
	touch server/internal/web/dist/.gitkeep

build-server:
	mkdir -p $(BIN_DIR)
	cd server && $(GO) build -trimpath -ldflags="-s -w -X donezo-kanban/server/internal/version.Version=$(VERSION)" -o ../$(BINARY) ./cmd/server

version:
	@echo $(VERSION)

test: test-client test-server

test-client:
	npm --prefix client test

test-server:
	cd server && $(GO) test -p 1 -count=1 -race ./...

lint:
	cd server && $(GO) vet ./...
	npm --prefix client run build

dev-db:
	$(COMPOSE) up -d

clean:
	rm -rf $(BIN_DIR) client/dist server/internal/web/dist
	mkdir -p server/internal/web/dist
	touch server/internal/web/dist/.gitkeep
