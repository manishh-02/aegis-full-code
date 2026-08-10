#include "aegis/function_spans.hpp"

#include <regex>
#include <sstream>
#include <unordered_set>

namespace aegis {

namespace {

// C-family control-flow / declaration keywords that can superficially
// match "identifier (...) {" (e.g. `for (...)  {`, `while (...) {`,
// `catch (...) {`) but are NOT function declarations. Excluded from the
// 4th (bare-call-like) capture group of func_sig_re specifically, since
// that group is the most permissive one.
const std::unordered_set<std::string>& non_function_keywords() {
  static const std::unordered_set<std::string> keywords = {
      "if", "for", "while", "switch", "catch", "else", "do", "try",
      "finally", "return",
  };
  return keywords;
}

}  // namespace

std::vector<FunctionSpan> find_function_spans(const std::string& content,
                                                const std::string& relative_path) {
  static const std::regex func_sig_re(
      R"((?:function\s+(\w+)\s*\(|(?:public|private|protected|static|async|export)\s+[\w<>\[\]]*\s*(\w+)\s*\([^)]*\)\s*\{?|(\w+)\s*[:=]\s*(?:async\s*)?\([^)]*\)\s*=>|(\w+)\s*\([^)]*\)\s*\{))");

  std::vector<FunctionSpan> spans;
  std::vector<std::pair<int, FunctionSpan>> active;
  int depth = 0;
  int line_no = 0;

  std::istringstream stream(content);
  std::string line;
  while (std::getline(stream, line)) {
    ++line_no;

    std::smatch m;
    if (std::regex_search(line, m, func_sig_re) && line.find('{') != std::string::npos) {
      std::string name;
      for (size_t g = 1; g < m.size(); ++g) {
        if (m[g].matched && !m[g].str().empty()) {
          name = m[g].str();
          break;
        }
      }
      if (!name.empty() && non_function_keywords().count(name) == 0) {
        FunctionSpan span;
        span.name = name;
        span.qualified_name = relative_path + "::" + name;
        span.start_line = line_no;
        active.push_back({depth, span});
      }
    }

    for (char ch : line) {
      if (ch == '{') {
        ++depth;
      } else if (ch == '}') {
        --depth;
        for (auto it = active.begin(); it != active.end();) {
          if (it->first == depth) {
            it->second.end_line = line_no;
            spans.push_back(it->second);
            it = active.erase(it);
          } else {
            ++it;
          }
        }
      }
    }
  }

  return spans;
}

}  // namespace aegis
