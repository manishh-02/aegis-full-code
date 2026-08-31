#pragma once

#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// Python deeper security analysis — Layer 2 for .py files, additive to
// (never replacing) the Layer 1 Aho-Corasick literal scan. Unlike a single
// literal-substring match, each detector here correlates a *dangerous
// sink call* with a *sign of dynamic/untrusted construction* on the same
// statement (an f-string, string concatenation, `.format()`, or an
// obviously unsafe keyword argument) — the same "combine two signals"
// approach used by the C/C++ analyzer's flow tracking, adapted to
// single-statement heuristics since Python's indentation-based scoping
// makes the C-style brace-depth span tracking inapplicable (see
// complexity_scanner.cpp's already-documented Python indentation gap).
//
// Detectors implemented:
//   - AEGIS-PY-001  SQL injection via dynamically-built query string
//                    passed to cursor.execute()/executemany() or
//                    SQLAlchemy's session.execute() (CWE-89). The sink
//                    call is treated as a single statement spanning
//                    however many lines its parentheses take to balance
//                    (paren-balance span tracking, the same "AST-lite"
//                    idea as find_function_spans()'s brace-balance for
//                    C/C++), so a dynamic-construction signal (e.g. an
//                    f-string) on a *later* line of a multi-line call
//                    such as `session.execute(text(f"""...{x}..."""))` is
//                    still caught, not just one on the sink's own line.
//   - AEGIS-PY-002  Command injection via os.system()/subprocess.* with
//                    a dynamically-built command or shell=True (CWE-78)
//   - AEGIS-PY-003  Insecure deserialization: yaml.load() without an
//                    explicit safe Loader, pickle.loads()/pickle.load(),
//                    or a bare loads()/load() call bound via
//                    `from pickle import loads` (with or without an `as`
//                    alias) — collected via a first pass over the file's
//                    import statements (CWE-502)
//   - AEGIS-PY-004  Path traversal via open()/os.path.join() built from a
//                    variable whose name suggests externally-controlled
//                    input (CWE-22)
//
// Known limitations (intentionally disclosed, not claimed as solved):
//   - Beyond the bounded multi-line statement span used for AEGIS-PY-001,
//     these are single-statement (line-local) heuristics with no
//     cross-function or cross-module taint tracking. A query built
//     dynamically several lines before the execute() call via an
//     intermediate variable, or passed through a helper function first,
//     is not detected.
//   - The multi-line statement span is capped at 20 lines and uses plain
//     paren-balance counting with no string-literal awareness, so a
//     literal ')' or '(' character inside a string within the span can
//     throw off the balance count on pathological input.
//   - The path-traversal detector's "looks externally controlled" check is
//     a variable-name heuristic (request/req/args/param/input/user/
//     filename), not real taint analysis — it can both miss real cases and
//     occasionally flag a safely-validated variable that happens to share
//     one of those name fragments.
std::vector<Finding> analyze_python(const std::string& relative_path,
                                     const std::string& content);

}  // namespace aegis
