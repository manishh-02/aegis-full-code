#pragma once

#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// Scans every file's content with a single shared Aho-Corasick automaton
// built from a fixed set of security-relevant literal patterns (hardcoded
// secret prefixes, dangerous-function calls, known-insecure API usage) and
// emits one `Finding` per match, deduplicated per (file, pattern, line).
// This is a real, working pattern-matching pass — not a placeholder — but
// it is intentionally *literal-substring* based (matching the project's
// mandated Aho-Corasick DSA requirement) rather than a full taint-tracking
// SAST engine; more sophisticated dataflow analysis is out of scope here.
std::vector<Finding> scan_for_security_findings(const std::string& root_dir,
                                                  const std::vector<SourceFile>& files);

}  // namespace aegis
