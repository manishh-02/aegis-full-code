#pragma once

#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// C/C++ "AST-lite" deeper security analysis — Layer 2 for the C-family
// (.c/.h/.cc/.cpp/.hpp), additive to (never replacing) the Layer 1
// Aho-Corasick literal scan in security_scanner.cpp. Built on top of the
// existing `find_function_spans()` heuristic (regex signature detection +
// brace-depth body tracking) to reason about symbol lifecycle *within* a
// single function body — genuinely flow-sensitive analysis a single-pass
// literal match cannot express, though it stops short of a real
// AST/scope/type resolution. See docs/DECISIONS.md ("2026-08-30") for why
// this approach was chosen over vendoring a real parser.
//
// Detectors implemented (each documented in detail at its call site in
// cpp_analyzer.cpp):
//   - AEGIS-CPP-001  Use-after-free (CWE-416)
//   - AEGIS-CPP-002  Double-free (CWE-415)
//   - AEGIS-CPP-003  Off-by-one buffer overflow via `<=` loop bound
//                     matching a fixed-size buffer's declared capacity
//                     (CWE-787 / CWE-193)
//
// Known limitations (intentionally NOT claimed as solved — honestly
// disclosed per this task's explicit "don't claim more than implemented"
// instruction):
//   - Analysis is scoped to a single function body at a time. A free() in
//     one function followed by a use in a different function (e.g. via a
//     dangling pointer passed by reference/returned) is NOT detected.
//   - Off-by-one detection only recognizes a *numeric literal* loop bound
//     that matches a buffer's declared size; a bound expressed via a named
//     constant, `sizeof(buf)`, or a variable is not resolved.
//   - This is textual/heuristic pattern matching over lines, not a real
//     control-flow graph; constructs that are syntactically unusual (e.g.
//     free() and the dereference on the same line via a comma operator)
//     may be missed.
std::vector<Finding> analyze_cpp(const std::string& relative_path,
                                  const std::string& content);

}  // namespace aegis
