#pragma once

#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// Builds a heuristic function-level call graph: for each brace-language
// file, finds function declarations (same signature heuristic as the
// complexity scanner) and, within each function's body, finds
// `identifier(` call-expressions matching OTHER known function names
// (from anywhere in the same repository — cross-file calls are included
// when the callee name is unique enough to identify). This is a
// heuristic, name-based call graph (not built from a real symbol table /
// type-resolved AST), which is an intentional, honestly-scoped
// approximation — true call-graph precision would require full semantic
// analysis per language, which is out of scope for this phase.
std::vector<CallEdge> build_call_graph(const std::vector<SourceFile>& files);

}  // namespace aegis
