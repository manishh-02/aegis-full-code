#pragma once

#include <string>

#include "aegis/types.hpp"

namespace aegis {

// Walks a repository root using an EXPLICIT ITERATIVE STACK-BASED
// DEPTH-FIRST SEARCH (not recursion, not std::filesystem::recursive_directory_iterator)
// per the project's real-DSA requirement. Skips well-known noise
// directories (.git, node_modules, dist, build, vendor, etc.) and counts
// lines only for a text-extension allow-list, capping per-file reads at
// a size ceiling to avoid pathological cases (binary files, huge lockfiles).
WalkResult walk_repository_dfs(const std::string& root_dir);

}  // namespace aegis
