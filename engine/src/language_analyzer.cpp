#include "aegis/language_analyzer.hpp"

#include <fstream>
#include <sstream>
#include <unordered_set>

#include "aegis/cpp_analyzer.hpp"
#include "aegis/javascript_analyzer.hpp"
#include "aegis/python_analyzer.hpp"

namespace aegis {

namespace {

std::string read_file(const std::string& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream.is_open()) return {};
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

bool is_cpp_extension(const std::string& ext) {
  static const std::unordered_set<std::string> exts = {".c", ".h", ".cc", ".cpp", ".hpp"};
  return exts.count(ext) > 0;
}

bool is_python_extension(const std::string& ext) { return ext == ".py"; }

bool is_js_ts_extension(const std::string& ext) {
  static const std::unordered_set<std::string> exts = {
      ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"};
  return exts.count(ext) > 0;
}

}  // namespace

const std::vector<LanguageAnalyzer>& builtin_language_analyzers() {
  static const std::vector<LanguageAnalyzer> analyzers = {
      {"cpp", is_cpp_extension, analyze_cpp},
      {"python", is_python_extension, analyze_python},
      {"javascript", is_js_ts_extension, analyze_javascript},
      // To add a new language (e.g. Java/Go per this task's extensibility
      // requirement): implement `analyze_java(relative_path, content)` in
      // a new java_analyzer.cpp/.hpp pair following the exact shape of
      // the three above, then add one line here:
      //   {"java", is_java_extension, analyze_java},
      // No other file needs to change — analysis_orchestrator.cpp already
      // calls run_language_analyzers() generically over this whole list.
  };
  return analyzers;
}

std::vector<Finding> run_language_analyzers(const std::string& /*root_dir*/,
                                             const std::vector<SourceFile>& files) {
  std::vector<Finding> findings;
  const auto& analyzers = builtin_language_analyzers();

  for (const auto& file : files) {
    // Same 2MB cap used by the Layer 1 scanner (security_scanner.cpp) —
    // avoids wasting time regex-scanning huge generated/vendored files.
    if (file.size_bytes > 2ULL * 1024 * 1024) continue;

    bool any_analyzer_handles = false;
    for (const auto& analyzer : analyzers) {
      if (analyzer.handles(file.extension)) {
        any_analyzer_handles = true;
        break;
      }
    }
    if (!any_analyzer_handles) continue;

    const std::string content = read_file(file.absolute_path);
    if (content.empty()) continue;

    for (const auto& analyzer : analyzers) {
      if (!analyzer.handles(file.extension)) continue;
      auto file_findings = analyzer.analyze(file.relative_path, content);
      findings.insert(findings.end(), file_findings.begin(), file_findings.end());
    }
  }

  return findings;
}

}  // namespace aegis
