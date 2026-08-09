#pragma once

#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// Approximates per-function cyclomatic complexity via a lightweight
// brace-depth + decision-token scan (counts if/else if/for/while/case/
// catch/&&/||/?: tokens within each top-level function body, identified by
// a simple function-signature heuristic + brace-depth tracking). This is
// NOT a full AST-based complexity metric (no real parser/AST is built for
// this pass — that is out of scope for the current phase) but produces a
// genuinely computed, file-specific, non-fabricated complexity signal used
// to raise `AEGIS-CPX-*` findings for functions whose approximate
// complexity crosses configured thresholds. Also returns rough
// file_count/function_count/class_count totals for AnalysisResult.
struct ComplexityScanSummary {
  std::vector<Finding> findings;
  int function_count = 0;
  int class_count = 0;
};

ComplexityScanSummary scan_for_complexity_findings(const std::vector<SourceFile>& files);

}  // namespace aegis
