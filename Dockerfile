# Multi-stage image: build the Vue frontend, then ship only the runtime files.
#
# Alpine is safe: no native modules anywhere (node:sqlite is built into Node itself),
# and the server is plain node:http with no platform-specific behavior.

# Build stage: install deps and produce web/dist with vite.
FROM node:26-alpine AS build
WORKDIR /app

# Deps first so the install layer is reused while sources change.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

# Sources, including the build config (vite.config.js, index.html, src/) and the
# runtime code the frontend build does not need but which is small.
COPY icons.generated.js vite.config.js index.html ./
COPY server/ server/
COPY shared/ shared/
COPY src/ src/

RUN npm run build

# Runtime stage: no node_modules at all — the server has zero runtime npm
# dependencies (only node: builtins, confirmed by reading every import), so the
# whole install tree would be dead weight in the image.
FROM node:26-alpine
WORKDIR /app

# package.json carries "type": "module", which the server's ESM imports need.
# node_modules is absent: vue/quasar/@quasar/extras are build-time only.
COPY package.json ./
COPY server/ server/
COPY shared/ shared/
COPY db/migrations/ db/migrations/
# The password reset script runs inside the container (docker compose exec ... node scripts/...);
# it imports only server/ modules already present plus node builtins.
COPY scripts/reset-admin-password.mjs scripts/reset-admin-password.mjs
COPY --from=build /app/icons.generated.js ./
COPY --from=build /app/web/dist web/dist

# The node image ships a non-root "node" user; own the data dir so it can create
# the database and uploads inside it. Path is outside /app so image rebuilds
# never touch data.
# HOST stays at the app default 0.0.0.0 (no ENV override): exposure is controlled
# by the compose port mapping, not by binding inside the container.
ENV DASHDELUXE_DATA_DIR=/var/lib/dashdeluxe
RUN mkdir -p /var/lib/dashdeluxe && chown -R node:node /var/lib/dashdeluxe
USER node

EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:4173/api/state || exit 1

CMD ["node", "server/index.js"]
