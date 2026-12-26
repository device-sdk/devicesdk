# DeviceSDK self-hosted server image: Bun API/WebSocket server + dashboard SPA.
#
#   docker build -t devicesdk .
#   docker run -p 8080:8080 -v ./data:/data devicesdk
#
# Multi-arch (amd64 + arm64 for Raspberry Pi) via docker buildx; see
# .github/workflows/docker.yml.

# ---- stage 1: build dashboard SPA + workspace packages (node toolchain) ----
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
# Workspace install scoped to what the image needs: server deps for the bun
# bundle, core for its dist, dashboard for the SPA build.
RUN pnpm install --frozen-lockfile \
	--filter @devicesdk/server... \
	--filter @devicesdk/dashboard... \
	--filter @repo/typescript-config
RUN pnpm build --filter @devicesdk/core \
	&& pnpm build --filter @devicesdk/dashboard

# ---- stage 2: bundle the server into a single file (bun toolchain) ----
FROM oven/bun:1.3.14 AS serverbuild
WORKDIR /repo
COPY --from=build /repo /repo
# Each device script runs in a worker thread, whose entry is its own bundle.
# The simulate tool runs user scripts in a separate Bun child. Bundle that
# entry too so the runtime image does not need the TypeScript sources.
# bubblewrap is deliberately NOT installed: a default Docker container blocks
# unprivileged user namespaces, so the self-test would fail anyway. Without
# bubblewrap (or on a host that allows userns), `auto` falls back to
# deployed-script-only simulation; see apps/docs/src/content/docs/mcp.md.
RUN cd apps/server \
	&& bun build src/mcp/simulateChild.ts --target=bun --format=esm --outfile /out/simulateChild.js \
	&& bun build src/runtime/scriptWorker.ts --target=bun --format=esm --outfile /out/scriptWorker.js \
	&& bun build src/healthcheck.ts --target=bun --format=esm --outfile /out/healthcheck.js \
	&& bun build src/server.ts --target=bun --outfile /out/server.js
# Build-time SQLite FTS5 index of apps/docs/src/content/docs (all .md/.mdx)
# for devicesdk_docs_search / devicesdk_docs_read (offline, version-pinned to
# this image - see apps/server/scripts/build-docs-index.ts). Docs reach the
# build context via stage 1's `COPY . .` (apps/docs is not excluded by
# .dockerignore).
RUN cd apps/server \
	&& bun run scripts/build-docs-index.ts ../../apps/docs/src/content/docs /out/docs-index.sqlite

# ---- stage 3: minimal runtime ----
FROM oven/bun:1.3.14-slim
WORKDIR /app
COPY --from=serverbuild /out/server.js /app/server.js
COPY --from=serverbuild /out/simulateChild.js /app/simulateChild.js
COPY --from=serverbuild /out/scriptWorker.js /app/scriptWorker.js
COPY --from=serverbuild /out/healthcheck.js /app/healthcheck.js
COPY --from=serverbuild /out/docs-index.sqlite /app/docs-index.sqlite
COPY --from=build /repo/apps/server/migrations /app/migrations
COPY --from=build /repo/apps/dashboard/dist/spa /app/public

ENV PORT=8080 \
	DATA_DIR=/data \
	PUBLIC_DIR=/app/public \
	MIGRATIONS_DIR=/app/migrations \
	DOCS_INDEX_PATH=/app/docs-index.sqlite \
	SCRIPT_WORKER_BUNDLE=/app/scriptWorker.js \
	SIMULATE_CHILD_BUNDLE=/app/simulateChild.js

# Run as an unprivileged user. The bun image ships a `bun` group/user (uid 1000),
# so reuse it rather than creating a new account that may collide with the host.
RUN mkdir -p /data && chown -R bun:bun /app /data
USER bun

EXPOSE 8080
VOLUME /data

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
	CMD ["bun", "/app/healthcheck.js"]

CMD ["bun", "run", "/app/server.js"]
