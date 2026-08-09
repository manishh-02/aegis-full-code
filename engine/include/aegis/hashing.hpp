#pragma once

#include <cstdint>
#include <string>

namespace aegis {

// Deterministic content hash (FNV-1a, 64-bit) used for:
//  - LRU cache keys (content-hash-based memoization)
//  - Finding fingerprints (rule_id + file_path + normalized snippet)
// FNV-1a chosen over std::hash because std::hash<std::string> is NOT
// guaranteed stable across process runs/compilers, and fingerprints must
// stay stable across scans (they're persisted and compared for
// de-duplication in the `findings.fingerprint` column).
uint64_t fnv1a_hash(const std::string& data);

std::string fnv1a_hash_hex(const std::string& data);

}  // namespace aegis
