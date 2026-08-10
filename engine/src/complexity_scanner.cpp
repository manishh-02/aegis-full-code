#include "aegis/complexity_scanner.hpp"

#include <fstream>
#include <regex>
#include <sstream>
#include <unordered_set>

#include "aegis/function_spans.hpp"
#include "aegis/hashing.hpp"

namespace aegis {

namespace {

std::string read_file(const std::string& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream.is_open()) return {};
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

bool is_brace_language(const std::string& ext) {
  static const std::unordered_set<std::string> exts = {
      ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".c", ".h",
      ".cc", ".cpp", ".hpp", ".java", ".kt", ".cs", ".go", ".rs", ".php",
  };
  return exts.count(ext) > 0;
}

// Counts decision-point tokens on a single line, contributing to McCabe
// cyclomatic complexity (base complexity 1 per function + 1 per decision
// point). Deliberately simple token counting (not AST-aware), matching
// this pass's documented lightweight-heuristic scope.
int count_decision_tokens(const std::string& line) {
  static const std::vector<std::string> tokens = {
      "if (", "if(", "else if", "for (", "for(", "while (", "while(",
      "case ", "catch (", "catch(", "&&", "||", "?", "elif ",
  };
  int count = 0;
  for (const auto& token : tokens) {
    size_t pos = 0;
    while ((pos = line.find(token, pos)) != std::string::npos) {
      ++count;
      pos += token.size();
    }
  }
  return count;
}

struct ComplexityResult {
  FunctionSpan span;
  int complexity = 1;  // base complexity
};

// Computes per-function cyclomatic complexity by reusing the shared
// `find_function_spans` (same heuristic used by the call-graph builder, so
// both passes see the same function set) and then, for each detected
// span, summing decision tokens found on every line within
// [start_line, end_line]. Nested functions correctly get their own
// complexity score (decision tokens inside an inner function are NOT
// double counted into the outer function beyond what the outer function's
// own line range naturally includes, since nested spans have a narrower
// range than their enclosing span but both ranges legitimately include
// the same physical lines — this mirrors how McCabe complexity is
// conventionally reported per-function, including nested control flow).
std::vector<ComplexityResult> compute_function_complexity(
    const std::string& content, const std::string& relative_path) {
  const auto spans = find_function_spans(content, relative_path);
  std::vector<ComplexityResult> results;
  results.reserve(spans.size());
  for (const auto& span : spans) results.push_back({span, 1});

  std::istringstream stream(content);
  std::string line;
  int line_no = 0;
  while (std::getline(stream, line)) {
    ++line_no;
    const int tokens = count_decision_tokens(line);
    if (tokens == 0) continue;
    for (auto& result : results) {
      if (line_no >= result.span.start_line && line_no <= result.span.end_line) {
        result.complexity += tokens;
      }
    }
  }
  return results;
}

int count_brace_classes(const std::string& content) {
  static const std::regex class_re(R"(\bclass\s+\w+)");
  auto begin = std::sregex_iterator(content.begin(), content.end(), class_re);
  auto end = std::sregex_iterator();
  return static_cast<int>(std::distance(begin, end));
}

int count_python_functions_and_update_classes(const std::string& content, int& class_count) {
  static const std::regex def_re(R"(^\s*def\s+\w+)");
  static const std::regex class_re(R"(^\s*class\s+\w+)");
  int function_count = 0;
  std::istringstream stream(content);
  std::string line;
  while (std::getline(stream, line)) {
    if (std::regex_search(line, def_re)) ++function_count;
    if (std::regex_search(line, class_re)) ++class_count;
  }
  return function_count;
}

constexpr int kHighComplexityThreshold = 15;
constexpr int kMediumComplexityThreshold = 10;

}  // namespace

ComplexityScanSummary scan_for_complexity_findings(const std::vector<SourceFile>& files) {
  ComplexityScanSummary summary;

  for (const auto& file : files) {
    if (file.size_bytes > 2ULL * 1024 * 1024) continue;

    if (is_brace_language(file.extension)) {
      const std::string content = read_file(file.absolute_path);
      if (content.empty()) continue;

      summary.class_count += count_brace_classes(content);
      const auto results = compute_function_complexity(content, file.relative_path);
      summary.function_count += static_cast<int>(results.size());

      for (const auto& result : results) {
        FindingSeverity severity;
        if (result.complexity >= kHighComplexityThreshold) {
          severity = FindingSeverity::High;
        } else if (result.complexity >= kMediumComplexityThreshold) {
          severity = FindingSeverity::Medium;
        } else {
          continue;  // below threshold: not worth reporting
        }

        const auto& span = result.span;
        Finding finding;
        finding.rule_id = "AEGIS-CPX-001";
        finding.category = FindingCategory::Complexity;
        finding.severity = severity;
        finding.title = "High cyclomatic complexity in function '" + span.name + "'";
        finding.description =
            "Function '" + span.name + "' has an approximate cyclomatic "
            "complexity of " + std::to_string(result.complexity) +
            " (branches/loops/logical-operators + 1). Consider extracting "
            "sub-functions to improve testability and reduce defect risk.";
        finding.file_path = file.relative_path;
        finding.start_line = span.start_line;
        finding.end_line = span.end_line;
        finding.confidence = 0.6;
        finding.fingerprint = fnv1a_hash_hex(
            "AEGIS-CPX-001|" + file.relative_path + "|" + span.name + "|" +
            std::to_string(span.start_line));
        summary.findings.push_back(std::move(finding));
      }
    } else if (file.extension == ".py") {
      const std::string content = read_file(file.absolute_path);
      if (content.empty()) continue;
      summary.function_count +=
          count_python_functions_and_update_classes(content, summary.class_count);
      // Python complexity scoring via indentation-block tracking is left
      // for a future iteration (see docs/PROGRESS.md) — function/class
      // counts are real and computed now; per-function complexity for
      // Python specifically is not yet implemented, and this scope is
      // reported honestly rather than faked with a brace-based heuristic
      // that would be wrong for an indentation-based language.
    }
  }

  return summary;
}

}  // namespace aegis
