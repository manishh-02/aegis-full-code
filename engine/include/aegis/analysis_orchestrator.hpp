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
//   4. scan_for_security_findings — Aho-Corasick multi-pattern literal scan
//      (Layer 1 — unconditional, language-agnostic, unchanged)
//   5. scan_for_complexity_findings — heuristic cyclomatic complexity
//   6. build_call_graph           — heuristic name-based call graph
//   7. run_language_analyzers     — Layer 2: extensible per-language
//      deeper analysis (C/C++, Python, JS/TS today; see
//      language_analyzer.hpp for how to add more)
// This is the single entrypoint the gRPC service handler calls.
AnalysisResult run_full_analysis(const std::string& repo_path);

}  // namespace aegis
