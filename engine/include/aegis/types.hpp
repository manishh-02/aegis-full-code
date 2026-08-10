#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

namespace aegis {

// A single source file discovered by the repository walker (DFS).
struct SourceFile {
  std::string relative_path;  // repo-root-relative, forward-slash separated
  std::string absolute_path;
  std::string extension;      // includes leading dot, e.g. ".ts"
  uint64_t size_bytes = 0;
  uint32_t line_count = 0;
};

// Result of walking the repository tree with an explicit iterative DFS.
struct WalkResult {
  std::vector<SourceFile> files;
  uint64_t total_files = 0;
  uint64_t total_lines = 0;
};

// A directed edge `from -> to` in the file-level dependency graph, built by
// regex-extracting import/require/include statements per file.
struct DependencyEdge {
  std::string from;
  std::string to;
};

// Adjacency-list dependency graph keyed by repo-relative file path.
struct DependencyGraph {
  std::vector<DependencyEdge> edges;
  std::unordered_map<std::string, std::vector<std::string>> adjacency;
};

// A directed edge in the heuristic function-level call graph.
struct CallEdge {
  std::string caller;  // "path::functionName"
  std::string callee;
};

enum class FindingCategory { Security, Complexity, Architecture, Quality };
enum class FindingSeverity { Critical, High, Medium, Low, Info };

struct Finding {
  std::string rule_id;
  FindingCategory category = FindingCategory::Quality;
  FindingSeverity severity = FindingSeverity::Info;
  std::string title;
  std::string description;
  std::string file_path;
  int start_line = 0;
  int end_line = 0;
  std::string cwe;
  double confidence = 0.5;
  std::string fingerprint;
  std::string snippet;
};

}  // namespace aegis
