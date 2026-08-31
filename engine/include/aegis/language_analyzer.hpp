#pragma once

#include <functional>
#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// "Layer 2" of the analysis pipeline: extensible, per-language deeper
// security analysis that runs ALONGSIDE (not instead of) the existing
// Layer 1 Aho-Corasick literal-pattern scan (`scan_for_security_findings`,
// see security_scanner.hpp — deliberately left unchanged).
//
// Each LanguageAnalyzer owns a narrow slice of file extensions and gets the
// full text content of every file matching them, once per file, and
// returns whatever Findings it detects. Multiple analyzers may claim the
// same extension (e.g. a future "generic secrets" analyzer alongside a
// C++-specific one) — all matching analyzers run and their findings are
// concatenated.
//
// Adding support for a new language does NOT require touching the gRPC
// layer, the proto contract, the backend, or any other language's
// analyzer: write one function matching `AnalyzeFn` below, wrap it in a
// `LanguageAnalyzer` with the right `handles` predicate, and add it to the
// vector returned by `builtin_language_analyzers()`. See
// docs/DECISIONS.md ("2026-08-30") for why this is heuristic
// (regex + function-span tracking) rather than a real AST/tree-sitter
// parse, and cpp_analyzer.hpp / python_analyzer.hpp /
// javascript_analyzer.hpp for the concrete per-language detectors
// currently registered.
using AnalyzeFn = std::function<std::vector<Finding>(
    const std::string& relative_path, const std::string& content)>;

struct LanguageAnalyzer {
  std::string name;                                   // for logging/debugging
  std::function<bool(const std::string& extension)> handles;
  AnalyzeFn analyze;
};

// The fixed set of analyzers currently registered. Order does not affect
// correctness (findings are simply concatenated) but is kept stable
// (C/C++, then Python, then JS/TS) to match the order languages were
// added in, per the task's "starting with C/C++" instruction.
const std::vector<LanguageAnalyzer>& builtin_language_analyzers();

// Runs every registered analyzer whose `handles(file.extension)` returns
// true against that file's content, for every file in `files`, and
// returns the concatenated findings. Files above the same 2MB cap used
// elsewhere in the engine are skipped (consistent with
// `security_scanner.cpp`'s existing size cap).
std::vector<Finding> run_language_analyzers(const std::string& root_dir,
                                             const std::vector<SourceFile>& files);

}  // namespace aegis
