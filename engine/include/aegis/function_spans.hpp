#pragma once

#include <string>
#include <vector>

namespace aegis {

// A heuristically-detected function/method body span within a single
// brace-language source file, used by BOTH the complexity scanner and the
// call-graph builder (factored out here so both passes agree on exactly
// the same set of detected functions instead of maintaining two
// independently-drifting regex heuristics).
struct FunctionSpan {
  std::string name;
  std::string qualified_name;  // "relative_path::name"
  int start_line = 0;
  int end_line = 0;
};

// Scans brace-delimited-language source text for function/method
// declarations using a signature-line heuristic + brace-depth tracking to
// find each function's body extent. `relative_path` is used only to build
// `qualified_name`. Deliberately excludes C-family control-flow keywords
// (if/for/while/switch/catch/...) that would otherwise false-positive
// match the same "identifier(...) {" shape as a real function signature.
std::vector<FunctionSpan> find_function_spans(const std::string& content,
                                                const std::string& relative_path);

}  // namespace aegis
