#pragma once

#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// Runs Tarjan's strongly-connected-components algorithm (iterative, not
// recursive, to avoid stack-overflow on large/deep repositories) over the
// dependency graph's adjacency list, and returns every SCC of size >= 2 —
// i.e. every genuine circular dependency among two or more files. A
// singleton SCC (a node with no self-loop) is NOT a cycle and is excluded.
std::vector<std::vector<std::string>> find_circular_dependencies(
    const DependencyGraph& graph);

}  // namespace aegis
