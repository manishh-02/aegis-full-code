# =============================================================================
# AEGIS Frontend — React + TypeScript + Tailwind (Vite build), served by nginx
#
# Multi-stage build:
#   1. build  — npm ci, `tsc -b && vite build` -> static dist/ bundle
#   2. runtime — nginx:alpine serving the static bundle, reverse-proxying
#                /api/* and /socket.io/* to the backend service (see
#                nginx.conf) so the SPA and API appear same-origin in
#                production, mirroring the Vite dev-server proxy config
#                (frontend/vite.config.ts) used in local development.
# =============================================================================

# ---- Stage 1: build ---------------------------------------------------------
FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- Stage 2: runtime (static file server) ----------------------------------
FROM nginx:1.27-alpine AS runtime

COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:80/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
