# AEGIS — Architecture Decision Records

Short, dated entries documenting non-obvious design choices and why they were
made. Newest entries at the top. This file is meant to be read alongside
`docs/PROGRESS.md` (which tracks *what* has been built and *when*) — this
file tracks *why* certain non-default choices were made, so future work
(including by a different agent/session) doesn't accidentally "fix" an
intentional decision.

---

## 2026-08-30 — Multi-language deeper analysis uses a pluggable "Layer 2" registry with heuristic line/regex + function-span tracking, not a vendored tree-sitter AST

**Context:** The multi-language security upgrade requires analysis "beyond
simple literal-pattern matching" (the existing Aho-Corasick `security_scanner.cpp`
layer), including AST-based analysis "where practical, starting with
C/C++", plus new Python and JavaScript/TypeScript detectors, structured so
Java/Go can be added later without rewriting the core engine.

**Decision:** Two additive pieces, with the existing literal scanner
(`scan_for_security_findings`) left completely untouched as Layer 1:

1. **`engine/include/aegis/language_analyzer.hpp` + `src/language_analyzer.cpp`**
   — a small registry of `LanguageAnalyzer{name, handles(ext), analyze(file,
   content)->vector<Finding>}` entries. `run_language_analyzers(root_dir,
   files)` walks the file list once, dispatches each file's content to every
   registered analyzer whose `handles()` matches the file's extension, and
   concatenates the findings. Adding a new language is "write one function
   with this signature and register it in `builtin_language_analyzers()`" —
   no changes to the gRPC layer, proto, orchestrator wiring beyond the one
   registration call, or backend.
2. **Per-language "AST-lite" detectors** (`cpp_analyzer.cpp`,
   `python_analyzer.cpp`, `javascript_analyzer.cpp`) built on top of the
   *existing* `find_function_spans()` heuristic (regex signature detection +
   brace-depth body tracking, already used by the complexity scanner and
   call-graph builder) rather than a real parser. For C/C++ specifically,
   this means tracking symbol lifecycle *within* a function span across
   lines — e.g. "was this pointer freed on an earlier line without an
   intervening reassignment before this dereference" — which is genuinely
   flow-sensitive analysis a single-pass literal/regex match cannot express,
   even though it falls short of a full AST with real scope/type
   resolution.

**Why not real tree-sitter parsing:** investigated directly against the
project's actual Docker build target (`debian:12-slim` = bookworm, per
`engine/Dockerfile`). `libtree-sitter-dev`/`libtree-sitter0` (the core C
parsing runtime library) *are* available via apt in bookworm, but the
prebuilt *grammar* packages are not — `apt-cache search tree-sitter` in a
fresh `debian:12-slim` container turns up only markdown/lua/vim/query
grammars, none for C, C++, Python, or JavaScript/TypeScript. Using real
tree-sitter would therefore require vendoring each grammar's generated
`parser.c` (one per language, typically fetched from each
`tree-sitter-<lang>` npm/GitHub release) directly into the repo, which
conflicts with this project's existing stated principle (see
`engine/CMakeLists.txt`'s comment on the protobuf/gRPC dependencies) of
using only system apt packages with no vendored/fetched build inputs, and
is a meaningfully larger, riskier change than the "incremental, test after
every step, never break what works" mandate for this task allows. The
heuristic approach reuses code (`function_spans.cpp`) already trusted by
two existing passes, keeps the build dependency-free, and is honestly
documented (here and in code comments) as heuristic — consistent with the
project's existing practice of disclosing exactly this kind of limitation
(see `complexity_scanner.cpp`'s documented Python indentation-complexity
gap).

**Consequences:** These detectors will miss vulnerabilities that require
real type/scope resolution (e.g. distinguishing a shadowed variable in a
nested block, or tracking a pointer across multiple function calls) and may
occasionally false-positive on code that merely *resembles* the flagged
pattern textually. Each detector's regression tests include a "clean" fixture
specifically chosen to probe for the most obvious false-positive shape (see
`tests/test_cpp_analyzer.cpp` etc.). If a future need arises for real
AST-level precision, the registry design in `language_analyzer.hpp` allows
swapping an individual language's `analyze()` implementation for a real
tree-sitter-backed one without touching the registry, the orchestrator, or
any other language's analyzer.

**Alternatives considered and rejected:**
- *Vendor tree-sitter grammar sources directly into the repo:* rejected for
  this task — real, but meaningfully larger in scope/risk than an
  incremental upgrade should attempt in one pass, and the core parsing
  library itself would still need linking/build wiring even with grammars
  vendored. Left as a documented future option, not precluded by anything
  built here.
- *Full symbolic/dataflow analysis (e.g. an SSA-based points-to analysis):*
  rejected as entirely out of scope for a heuristic engine with no existing
  IR — would effectively require building a real compiler frontend.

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
