# AEGIS — Architecture Decision Records

Short, dated entries documenting non-obvious design choices and why they were
made. Newest entries at the top. This file is meant to be read alongside
`docs/PROGRESS.md` (which tracks *what* has been built and *when*) — this
file tracks *why* certain non-default choices were made, so future work
(including by a different agent/session) doesn't accidentally "fix" an
intentional decision.

---

## 2026-08-10 — Engine reads repository snapshots from a local filesystem path, not inline gRPC bytes

**Context:** The `AnalyzeRepository` RPC (see `engine/proto/analysis.proto`)
takes a `repo_path: string` field — a path on disk — rather than streaming
the repository's file contents as bytes over the gRPC call itself.

**Decision:** The backend's `aegis-ingestion` worker downloads and extracts
a GitHub tarball into `SANDBOX_WORKDIR/scans/<scanId>/repo` (a local
directory on the same machine). It records that path in
`scan_stages.metadata.localSnapshotPath` for the `INGESTION` stage row. The
`aegis-analysis` worker later reads that same metadata field and passes the
path directly to the engine via `AnalyzeRepository({ repoPath })`. The C++
engine (a sibling process on the same host in this sandbox, and in the
initial production topology) opens that path directly with ordinary
filesystem calls.

**Why:**
- Avoids serializing a potentially large repository tree (thousands of
  files) into a single gRPC message twice — once from GitHub to the
  ingestion worker, and again from the ingestion worker to the engine.
  gRPC message size limits (`ENGINE_GRPC_MAX_MESSAGE_MB`, default 64MB)
  would also make this fragile for larger repos without a chunked-streaming
  RPC, which adds complexity for no benefit when the two processes already
  share a filesystem.
- Keeps the RPC contract minimal (`scan_id`, `repository_id`, `repo_path` —
  three strings) rather than needing a bidirectional streaming RPC just to
  hand off a directory tree.
- The engine is versioned and deployed as a co-located sibling process to
  the Node backend/worker (same container/host), so "shared local disk" is
  a safe assumption for the initial deployment target, and PM2 manages both
  as sibling processes on the same sandbox VM today.

**Consequences / what would need to change for a distributed deployment:**
If the C++ engine is ever deployed on a separate host/container from the
Node worker (e.g. horizontally scaled engine pool behind a load balancer),
`repo_path` would need to resolve to a *shared* volume (e.g. an NFS/EFS
mount both sides can reach), or the engine would need its own S3 client to
independently fetch the same snapshot key the ingestion worker uploaded
(the `isAwsS3Configured()` / S3 upload path is a separate, not-yet-built
milestone — see docs/PROGRESS.md). The **RPC contract itself would not
need to change** in that scenario — `repo_path` could point at the shared
mount path, or a future protocol version could add an alternate `s3_key`
field as a `oneof` alternative to `repo_path` without breaking existing
callers. This decision does not preclude that evolution; it simply defers
it since neither S3 nor multi-host engine deployment exists yet.

**Alternatives considered and rejected:**
- *Stream file bytes inline over gRPC (bidi streaming RPC):* rejected for
  the initial implementation — significant added complexity (chunking,
  backpressure, reconstructing the tree structure) for a benefit (host
  independence) that doesn't apply to the current single-host sandbox
  topology, and can be added later without breaking the `repo_path` shape
  if truly needed (see Consequences above).
- *Base64-encode a tarball into a single RPC field:* rejected — hits the
  message-size ceiling far too easily even for medium-sized repos, and
  gains nothing over just passing a path when the processes share a disk.

---

## 2026-08-10 — Two distinct finding fingerprint algorithms (engine FNV-1a vs. backend sha256), not reconciled into one

**Context:** The C++ engine computes an FNV-1a-based `fingerprint` per
`Finding` (see `engine/src/security_scanner.cpp` /
`complexity_scanner.cpp`), returned as a field on the proto `Finding`
message. Independently, the backend's `findingRepository.ts` computes its
own sha256-based fingerprint (`computeFindingFingerprint()`, keyed on
`repositoryId:ruleId:filePath:startLine`) which is what's actually stored
in the `findings.fingerprint` DB column and enforces dedup at the database
level.

**Decision:** `backend/src/services/analysisService.ts` does **not** pass
the engine's fingerprint through into `createFinding()`. The two
fingerprints are computed, used, and stored completely independently. The
engine's fingerprint is exposed on the `EngineFinding` TypeScript type (see
`backend/src/grpc/engineClient.ts`) for now-unused future consumers, but is
otherwise discarded once a finding is persisted.

**Why:** The two fingerprints solve different problems:
- The engine's FNV-1a fingerprint exists to let the *engine itself*
  potentially dedupe/diff findings across incremental re-scans of the same
  commit range in a future incremental-analysis mode — an internal detail
  of the engine's own scanning algorithms.
- The backend's sha256 fingerprint is the actual uniqueness/identity key
  used by the `findings` table today, and it's derived from fields the
  backend already has authoritative control over regardless of which
  engine version produced the finding.

Conflating the two (e.g. overwriting the backend's own fingerprint with the
engine's) would risk silently changing the DB's dedup behavior any time the
engine's internal hashing algorithm changes, for no actual benefit today.

**Consequences:** If a future feature needs cross-scan "is this the same
finding instance" tracking that specifically needs the engine's own
fingerprint (e.g. trend-lines per finding across many scans, tied to the
engine's notion of identity rather than the backend's), it should be added
as an explicit new column (e.g. `findings.engine_fingerprint`) rather than
repurposing either existing fingerprint field.

---

*(Add new entries above this line, newest first.)*
