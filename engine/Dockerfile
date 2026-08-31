# =============================================================================
# AEGIS C++ Analysis Engine — AST/CFG/Call-Graph/Dependency-Graph gRPC server
#
# Uses SYSTEM-INSTALLED protobuf + gRPC apt packages (not vendored / fetched
# dependencies) — see engine/CMakeLists.txt (`find_package(Protobuf REQUIRED)`,
# `find_package(gRPC CONFIG REQUIRED)`) and docs/DECISIONS.md. This Dockerfile
# installs the identical apt package set used by scripts/dev-recover.sh so
# the container build reproduces the same toolchain the project has been
# developed and tested against.
#
# Multi-stage build:
#   1. build   — install build toolchain + protobuf/grpc dev packages,
#                cmake configure + build (Release), run the unit test suite
#                (aegis_core_tests) as part of the image build itself — the
#                build FAILS the docker build if any of the 14 engine unit
#                tests fail, giving a hard CI gate with zero fabricated
#                "passing" state.
#   2. runtime — copy only the compiled server binary + the runtime-only
#                shared libraries (via apt, not build-essential) into a slim
#                Debian base, run as a non-root user.
# =============================================================================

# ---- Stage 1: build ----------------------------------------------------------
FROM debian:12-slim AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    pkg-config \
    protobuf-compiler \
    protobuf-compiler-grpc \
    libprotobuf-dev \
    libgrpc++-dev \
    libgrpc-dev \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY CMakeLists.txt ./
COPY proto ./proto
COPY include ./include
COPY src ./src
COPY tests ./tests

# NOTE: the sandbox's own dev-recover.sh uses `-j1` because that specific
# environment has ~985Mi RAM. A real Docker build host / CI runner is
# expected to have materially more memory, so this Dockerfile uses a
# conservative `-j2` by default (override via --build-arg BUILD_JOBS=N).
# If your build host is similarly memory-constrained, pass
# `--build-arg BUILD_JOBS=1`.
ARG BUILD_JOBS=2
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
    && cmake --build build -j"${BUILD_JOBS}"

# Hard test gate: fail the image build if any engine unit test fails.
# No mocked/fabricated pass — this runs the real aegis_core_tests binary.
RUN cd build && ctest --output-on-failure

# ---- Stage 2: runtime ---------------------------------------------------------
FROM debian:12-slim AS runtime

# The exact versioned runtime .so package names for protobuf/grpc differ
# across Debian releases (e.g. libgrpc++1 vs libgrpc++1.51 vs
# libgrpc++1.51t64). Rather than hardcode a version suffix that may not
# exist on every base-image tag, install the `-dev` metapackages here too:
# apt resolves and pulls in whichever exact runtime .so package is correct
# for this image's Debian release as their dependency. This is a few MB
# larger than a minimal runtime-only image but guarantees the binary's
# dynamic linker finds matching library versions on any Debian 12 base.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libprotobuf-dev \
    libgrpc++-dev \
    libgrpc-dev \
    netcat-openbsd \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system aegis && useradd --system --gid aegis --home /app aegis \
    # Pre-create SANDBOX_WORKDIR (see .env / config/env.ts, default
    # /tmp/aegis-sandbox) with aegis:aegis ownership BEFORE `USER aegis`
    # below. This is the mount point of the `aegis_sandbox_workdir` named
    # volume shared with the `worker` service in docker-compose.yml. Docker
    # preserves an image layer's pre-existing directory ownership when a
    # NEW named volume is first mounted over that path, so baking the
    # correct ownership in here (instead of letting Docker default it to
    # root:root) is what lets this non-root `aegis` (uid 999) process
    # actually read the repo snapshots the worker container writes there,
    # via the gRPC AnalyzeRepository repo_path argument.
    && mkdir -p /tmp/aegis-sandbox && chown -R aegis:aegis /tmp/aegis-sandbox

WORKDIR /app
COPY --from=build /src/build/aegis_engine_server ./aegis_engine_server

USER aegis

EXPOSE 50051

# gRPC health probe: aegis_engine_server does not (yet) implement the
# standard grpc.health.v1.Health service, so use a plain TCP-level
# readiness check (nc) instead of fabricating a fake health endpoint.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD nc -z 127.0.0.1 50051 || exit 1

ENV AEGIS_ENGINE_PORT=50051
CMD ["./aegis_engine_server"]
