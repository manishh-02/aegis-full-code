#pragma once

#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// Builds a file-level dependency graph by regex-extracting import/require/
// include statements from each file's source text and resolving relative
// specifiers (./foo, ../bar/baz) against the file's own directory to
// produce a repo-relative target path when the target file actually
// exists in `files`. Non-resolvable specifiers (bare npm package names,
// std headers like <vector>) are simply not added as edges — the graph
// only models INTRA-repository dependencies, which is what circular-
// dependency detection (Tarjan SCC) actually needs.
//
// Supports (via targeted regexes, not a full parser — deliberately
// lightweight since this runs across an entire repository per scan):
//   - JS/TS: `import ... from '...'`, `import('...')`, `require('...')`
//   - Python: `from . import x`, `import .module`, relative-style only
//   - C/C++: `#include "local/header.h"` (quoted only, not <angle> system headers)
DependencyGraph build_dependency_graph(const std::string& root_dir,
                                        const std::vector<SourceFile>& files);

}  // namespace aegis
