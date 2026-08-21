#!/usr/bin/env bash
#
# dev-recover.sh — one-shot local-dev environment recovery for the Aegis sandbox.
#
# WHY THIS EXISTS
# ----------------
# This sandbox has no persistent systemd/Docker layer for apt-installed services or
# `node_modules`. When the sandbox is reset (which has happened multiple times across
# this project's history), everything under `/home/user/webapp` that is tracked by git
# survives, but the following are wiped and must be recreated from scratch:
#   - apt packages: postgresql-17, postgresql-17-pgvector, postgresql-server-dev-17,
#     redis-server
#   - the `aegis` Postgres role / `aegis_dev` database / `vector` extension
#   - `.env` (deliberately gitignored — never commit real or even placeholder secrets)
#   - `backend/node_modules`, `frontend/node_modules`
#   - the compiled `backend/dist` output
#   - the PM2-managed `aegis-backend` process
#
# This script re-does all of the above idempotently, so recovery after a reset is a
# single command instead of a multi-step manual investigation every time.
#
# USAGE
# -----
#   bash scripts/dev-recover.sh
#
# This script is SAFE TO RE-RUN at any time, even when nothing is broken — every step
# checks for existing state before creating anything.
#
# This script NEVER fabricates or requests real external credentials. It only ever
# fills in local-development-only values (DB password, JWT signing secret) that have
# no meaning outside this sandbox. All external integration credentials (GitHub App,
# GitHub OAuth, GitHub webhook secret, AWS, OpenAI) are always left blank in `.env`,
# exactly as in `.env.example`. The app is expected to report `IntegrationNotConfigured`
# (HTTP 503) for those until a real operator supplies real values via the Deploy panel
# or a properly-secured secret store — never via this script.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Aegis dev environment recovery starting in: $ROOT_DIR"

# ---------------------------------------------------------------------------
# 1. System packages (Postgres 17 + pgvector, Redis)
# ---------------------------------------------------------------------------
NEED_APT_INSTALL=0
for pkg in postgresql-17 postgresql-17-pgvector postgresql-server-dev-17 redis-server \
           cmake protobuf-compiler protobuf-compiler-grpc libprotobuf-dev \
           libgrpc++-dev libgrpc-dev; do
  if ! dpkg -s "$pkg" >/dev/null 2>&1; then
    NEED_APT_INSTALL=1
  fi
done

if [ "$NEED_APT_INSTALL" -eq 1 ]; then
  echo "==> Installing missing system packages (postgresql-17, pgvector, redis-server, cmake, protobuf, grpc)..."
  sudo apt-get update -qq
  sudo apt-get install -y -qq \
    postgresql-17 postgresql-17-pgvector postgresql-server-dev-17 redis-server \
    cmake protobuf-compiler protobuf-compiler-grpc libprotobuf-dev \
    libgrpc++-dev libgrpc-dev pkg-config
else
  echo "==> System packages already present, skipping apt install."
fi

# ---------------------------------------------------------------------------
# 2. Start services (no systemd PID 1 in this sandbox — must be started manually)
# ---------------------------------------------------------------------------
echo "==> Starting PostgreSQL..."
sudo service postgresql start || true
sleep 2

echo "==> Starting Redis..."
sudo service redis-server start || true
sleep 1

echo "==> Verifying PostgreSQL is accepting connections..."
for i in $(seq 1 10); do
  if sudo -u postgres psql -c "SELECT 1;" >/dev/null 2>&1; then
    break
  fi
  echo "    ...waiting for postgres ($i/10)"
  sleep 1
done
sudo -u postgres psql -c "SELECT version();"

echo "==> Verifying Redis is responding..."
redis-cli ping

# ---------------------------------------------------------------------------
# 3. Postgres role / database / pgvector extension (idempotent)
# ---------------------------------------------------------------------------
echo "==> Ensuring 'aegis' role exists..."
sudo -u postgres psql -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='aegis') THEN CREATE ROLE aegis LOGIN PASSWORD 'aegis_dev_password'; END IF; END \$\$;"

echo "==> Ensuring 'aegis_dev' database exists..."
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='aegis_dev'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE DATABASE aegis_dev OWNER aegis;"
fi
sudo -u postgres psql -d aegis_dev -c "GRANT ALL PRIVILEGES ON DATABASE aegis_dev TO aegis;"
sudo -u postgres psql -d aegis_dev -c "ALTER SCHEMA public OWNER TO aegis; GRANT ALL ON SCHEMA public TO aegis;"

echo "==> Ensuring pgvector extension is enabled..."
sudo -u postgres psql -d aegis_dev -c "CREATE EXTENSION IF NOT EXISTS vector;"
sudo -u postgres psql -d aegis_dev -c "\dx"

# ---------------------------------------------------------------------------
# 4. .env (gitignored — recreated from .env.example with local-only dev values)
# ---------------------------------------------------------------------------
if [ ! -f "$ROOT_DIR/.env" ]; then
  echo "==> .env missing — recreating from .env.example with local-dev-only values..."
  cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
  python3 - "$ROOT_DIR/.env" <<'PYEOF'
import re, sys
path = sys.argv[1]
with open(path) as f:
    content = f.read()

replacements = {
    "DATABASE_URL": "postgresql://aegis:aegis_dev_password@localhost:5432/aegis_dev",
    "PGPASSWORD": "aegis_dev_password",
    "JWT_SECRET": "dev_only_local_jwt_secret_change_me_in_production_1234567890",
}

for key, val in replacements.items():
    pattern = re.compile(rf"^{key}=.*$", re.MULTILINE)
    if pattern.search(content):
        content = pattern.sub(f"{key}={val}", content)
    else:
        content += f"\n{key}={val}\n"

with open(path, "w") as f:
    f.write(content)
print("    .env written with local-dev DB/JWT values; all external creds left blank.")
PYEOF
else
  echo "==> .env already exists, leaving it untouched."
fi

# ---------------------------------------------------------------------------
# 5. node_modules (backend + frontend)
# ---------------------------------------------------------------------------
if [ ! -d "$ROOT_DIR/backend/node_modules" ]; then
  echo "==> Installing backend node_modules..."
  (cd "$ROOT_DIR/backend" && npm install)
else
  echo "==> backend/node_modules already present, skipping."
fi

if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  echo "==> Installing frontend node_modules..."
  (cd "$ROOT_DIR/frontend" && npm install)
else
  echo "==> frontend/node_modules already present, skipping."
fi

# ---------------------------------------------------------------------------
# 6. Database migrations
# ---------------------------------------------------------------------------
echo "==> Running database migrations..."
(cd "$ROOT_DIR/backend" && npx tsx src/db/migrate.ts)

# ---------------------------------------------------------------------------
# 7. Build backend
# ---------------------------------------------------------------------------
echo "==> Building backend..."
(cd "$ROOT_DIR/backend" && npm run build)

# ---------------------------------------------------------------------------
# 7a. Build frontend (the aegis-frontend PM2 app runs `vite preview`, which
#     serves the built dist/ bundle — it 404s on every route until this has
#     run at least once; a fresh sandbox reset wipes frontend/dist).
# ---------------------------------------------------------------------------
echo "==> Building frontend..."
(cd "$ROOT_DIR/frontend" && npm run build)

# ---------------------------------------------------------------------------
# 7b. Build C++ engine (if the engine/ directory exists but hasn't been
#     configured/built yet in this sandbox instance — a fresh reset wipes
#     the build/ directory and the apt-installed toolchain, but the
#     CMakeLists.txt / src / proto files survive via git).
# ---------------------------------------------------------------------------
if [ -d "$ROOT_DIR/engine" ] && [ -f "$ROOT_DIR/engine/CMakeLists.txt" ]; then
  echo "==> Building C++ analysis engine..."
  mkdir -p "$ROOT_DIR/engine/build"
  # NOTE: this sandbox has only ~985Mi RAM total. Building the gRPC/protobuf-generated
  # code with -j"$(nproc)" (2 cores) spawns two cc1plus processes at ~290MB each and
  # thrashes into swap, hanging for 300s+. Always build single-threaded here.
  (cd "$ROOT_DIR/engine/build" && cmake .. -DCMAKE_BUILD_TYPE=Release >/dev/null && cmake --build . -j1)
  echo "==> Running engine unit tests..."
  (cd "$ROOT_DIR/engine/build" && ./aegis_core_tests)
fi

# ---------------------------------------------------------------------------
# 8. Start via PM2
# ---------------------------------------------------------------------------
echo "==> (Re)starting aegis-backend via PM2..."
fuser -k 4000/tcp 2>/dev/null || true
fuser -k 50051/tcp 2>/dev/null || true
(cd "$ROOT_DIR" && pm2 start ecosystem.config.cjs 2>&1) || (cd "$ROOT_DIR" && pm2 restart all)

sleep 1
echo "==> Smoke test:"
curl -s http://localhost:4000/health && echo
curl -s http://localhost:4000/api/system/status && echo

echo "==> Recovery complete."
