#include "aegis/analysis_orchestrator.hpp"

#include <chrono>

#include "aegis/call_graph.hpp"
#include "aegis/complexity_scanner.hpp"
#include "aegis/dependency_graph.hpp"
#include "aegis/language_analyzer.hpp"
#include "aegis/repo_walker.hpp"
#include "aegis/security_scanner.hpp"
#include "aegis/tarjan_scc.hpp"

namespace aegis {

AnalysisResult run_full_analysis(const std::string& repo_path) {
  const auto started_at = std::chrono::steady_clock::now();

  AnalysisResult result;

  // 1. Iterative stack-based DFS walk.
  const WalkResult walk = walk_repository_dfs(repo_path);
  result.file_count = static_cast<int>(walk.total_files);

  // 2. Dependency graph (regex-based import/include extraction, resolved
  //    against the actually-discovered file set).
  result.dependency_graph = build_dependency_graph(repo_path, walk.files);

  // 3. Tarjan SCC circular-dependency detection over the dependency graph.
  result.circular_dependencies = find_circular_dependencies(result.dependency_graph);

  // Emit one architecture-category finding per circular dependency found —
  // this is what makes the DSA result actually visible to the user as a
  // finding, not just an internal graph structure.
  for (const auto& cycle : result.circular_dependencies) {
    Finding finding;
    finding.rule_id = "AEGIS-ARCH-001";
    finding.category = FindingCategory::Architecture;
    finding.severity = cycle.size() > 3 ? FindingSeverity::High : FindingSeverity::Medium;
    finding.title = "Circular dependency detected among " +
                     std::to_string(cycle.size()) + " files";
    std::string joined;
    for (size_t i = 0; i < cycle.size(); ++i) {
      if (i > 0) joined += " -> ";
      joined += cycle[i];
    }
    finding.description =
        "Tarjan's strongly-connected-components algorithm found a circular "
        "import dependency: " + joined + " -> " + cycle[0] +
        ". Circular dependencies increase coupling and can cause "
        "initialization-order bugs; consider extracting shared code into a "
        "separate module that both sides depend on.";
    finding.file_path = cycle[0];
    finding.start_line = 1;
    finding.end_line = 1;
    finding.confidence = 0.8;
    finding.fingerprint = "AEGIS-ARCH-001|" + joined;
    result.findings.push_back(std::move(finding));
  }

  // 4. Aho-Corasick multi-pattern security scan.
  const auto security_findings = scan_for_security_findings(repo_path, walk.files);
  result.findings.insert(result.findings.end(), security_findings.begin(),
                          security_findings.end());

  // 5. Heuristic cyclomatic complexity scan.
  const auto complexity_summary = scan_for_complexity_findings(walk.files);
  result.function_count = complexity_summary.function_count;
  result.class_count = complexity_summary.class_count;
  result.findings.insert(result.findings.end(), complexity_summary.findings.begin(),
                          complexity_summary.findings.end());

  // 6. Heuristic name-based call graph.
  result.call_graph = build_call_graph(walk.files);

  // 7. Layer 2: extensible per-language deeper security analysis (C/C++
  //    use-after-free/double-free/off-by-one, Python SQLi/command-
  //    injection/insecure-deserialization/path-traversal, JS/TS SQLi/
  //    path-traversal/insecure-deserialization/prototype-pollution). This
  //    is additive to (never replaces) the Layer 1 Aho-Corasick literal
  //    scan in step 4 above — see docs/DECISIONS.md ("2026-08-30") and
  //    language_analyzer.hpp for the registry design that lets new
  //    languages be added without touching this orchestrator again.
  const auto language_findings = run_language_analyzers(repo_path, walk.files);
  result.findings.insert(result.findings.end(), language_findings.begin(),
                          language_findings.end());

  const auto finished_at = std::chrono::steady_clock::now();
  result.duration_ms = static_cast<int>(
      std::chrono::duration_cast<std::chrono::milliseconds>(finished_at - started_at)
          .count());

  return result;
}

}  // namespace aegis
