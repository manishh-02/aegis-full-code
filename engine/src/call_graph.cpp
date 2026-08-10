#include "aegis/call_graph.hpp"

#include <fstream>
#include <regex>
#include <sstream>
#include <unordered_map>
#include <unordered_set>

#include "aegis/function_spans.hpp"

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

}  // namespace

std::vector<CallEdge> build_call_graph(const std::vector<SourceFile>& files) {
  std::vector<CallEdge> edges;

  // Pass 1: collect every function name declared anywhere in the
  // repository, mapped to its fully-qualified "path::name" — this is the
  // "known callee" universe the heuristic matches call-sites against.
  std::unordered_map<std::string, std::vector<std::string>> name_to_qualified;
  std::unordered_map<std::string, std::pair<std::string, std::string>> file_content_and_spans_cache;
  std::vector<std::pair<SourceFile, std::vector<FunctionSpan>>> per_file_spans;

  for (const auto& file : files) {
    if (!is_brace_language(file.extension)) continue;
    if (file.size_bytes > 2ULL * 1024 * 1024) continue;
    const std::string content = read_file(file.absolute_path);
    if (content.empty()) continue;

    const auto spans = find_function_spans(content, file.relative_path);
    for (const auto& span : spans) {
      name_to_qualified[span.name].push_back(span.qualified_name);
    }
    per_file_spans.emplace_back(file, spans);
  }

  // Pass 2: for each function body, scan for `identifier(` call
  // expressions and, if `identifier` matches exactly one known function
  // name in the whole repo, emit a call edge. Ambiguous names (declared in
  // more than one place — e.g. a common helper name reused across files)
  // are intentionally skipped rather than guessing, to avoid fabricating a
  // wrong edge.
  static const std::regex call_re(R"(\b([A-Za-z_]\w*)\s*\()");
  static const std::unordered_set<std::string> language_keywords = {
      "if", "for", "while", "switch", "catch", "function", "return",
      "typeof", "new", "delete", "sizeof", "static_cast", "reinterpret_cast",
      "const_cast", "dynamic_cast",
  };

  for (const auto& [file, spans] : per_file_spans) {
    const std::string content = read_file(file.absolute_path);
    if (content.empty()) continue;

    std::istringstream stream(content);
    std::string line;
    int line_no = 0;
    while (std::getline(stream, line)) {
      ++line_no;
      // Find which function span (if any) contains this line.
      const FunctionSpan* enclosing = nullptr;
      for (const auto& span : spans) {
        if (line_no >= span.start_line && line_no <= span.end_line) {
          enclosing = &span;
          break;
        }
      }
      if (!enclosing) continue;

      auto begin = std::sregex_iterator(line.begin(), line.end(), call_re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        const std::string callee_name = (*it)[1].str();
        if (language_keywords.count(callee_name) > 0) continue;
        // Note: self-recursive calls (callee_name == enclosing->name) are
        // intentionally NOT skipped — recursion is a real, meaningful edge.

        auto found = name_to_qualified.find(callee_name);
        if (found == name_to_qualified.end()) continue;
        if (found->second.size() != 1) continue;  // ambiguous — skip

        edges.push_back(CallEdge{enclosing->qualified_name, found->second[0]});
      }
    }
  }

  // De-duplicate identical edges (same call site pattern repeated across
  // many lines of the same function would otherwise produce many
  // duplicate edges for a loop calling the same helper repeatedly).
  std::unordered_set<std::string> seen;
  std::vector<CallEdge> deduped;
  for (auto& edge : edges) {
    std::string key = edge.caller + "->" + edge.callee;
    if (seen.insert(key).second) deduped.push_back(std::move(edge));
  }
  return deduped;
}

}  // namespace aegis
