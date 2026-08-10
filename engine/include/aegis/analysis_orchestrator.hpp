#pragma once

#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

struct AnalysisResult {
  int file_count = 0;
  int function_count = 0;
  int class_count = 0;
  int duration_ms = 0;

  DependencyGraph dependency_graph;
  std::vector<CallEdge> call_graph;
  std::vector<std::vector<std::string>> circular_dependencies;
  std::vector<Finding> findings;
};

// Orchestrates the full static-analysis pipeline over a repository
// snapshot already extracted to `repo_path`:
//   1. walk_repository_dfs        — iterative stack-based DFS file walk
//   2. build_dependency_graph     — regex-based import/include extraction
//   3. find_circular_dependencies — Tarjan SCC over the dependency graph
//   4. scan_for_security_findings — Aho-Corasick multi-pattern secret scan
//   5. scan_for_complexity_findings — heuristic cyclomatic complexity
//   6. build_call_graph           — heuristic name-based call graph
// This is the single entrypoint the gRPC service handler calls.
AnalysisResult run_full_analysis(const std::string& repo_path);

}  // namespace aegis
