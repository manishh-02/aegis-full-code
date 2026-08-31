#pragma once

#include <string>
#include <vector>

#include "aegis/types.hpp"

namespace aegis {

// JavaScript/TypeScript deeper security analysis — Layer 2 for
// .js/.jsx/.ts/.tsx/.mjs/.cjs files, additive to (never replacing) the
// Layer 1 Aho-Corasick literal scan. Like the Python analyzer, this uses
// single-statement "combine two signals" heuristics (a dangerous sink +
// a sign of dynamic/untrusted construction on the same statement) rather
// than a real AST/taint analysis.
//
// Detectors implemented:
//   - AEGIS-JS-001  SQL injection via dynamically-built query string
//                    passed to a db.query()/connection.query()-style call
//                    (CWE-89)
//   - AEGIS-JS-002  Path traversal via fs.*() called with a path built
//                    from req.params/req.query/req.body (CWE-22)
//   - AEGIS-JS-003  Insecure deserialization via JSON.parse() combined
//                    with a subsequent eval()/Function() reconstruction
//                    pattern, and unsafe use of node-serialize-style
//                    unserialize() (CWE-502)
//   - AEGIS-JS-004  Prototype-pollution-prone Object.assign()/deep-merge
//                    pattern applied directly to req.body without a
//                    denylist for '__proto__'/'constructor' (CWE-1321)
//   - AEGIS-JS-005  NoSQL injection via a MongoDB $where clause whose
//                    value is built with template-literal interpolation
//                    or string concatenation (CWE-943) — added after
//                    real-world testing against OWASP/NodeGoat's
//                    app/data/allocations-dao.js, which has exactly this
//                    pattern for its intentional "A1-2 NoSQL Injection"
//                    training vulnerability
//
// Known limitations (intentionally disclosed, not claimed as solved):
//   - Single-statement (line-local) heuristics only, same caveat as the
//     Python analyzer — no cross-function/module taint tracking.
//   - AEGIS-JS-002/004's "looks like user input" checks are textual
//     (req.params/req.query/req.body/req.headers), not real taint
//     analysis, and will miss input reached through an intermediate
//     variable or a non-Express-style framework.
//   - Comment handling is a simple line-scanning state machine (skips
//     '//'/'*'-prefixed lines and tracks /* ... */ block-comment state
//     across lines) rather than a real tokenizer, so it does not
//     understand '/*'/'*/'/'//' appearing inside a string or template
//     literal — this can rarely cause a line to be mis-classified as
//     comment/non-comment on pathological input containing those
//     character sequences inside quotes.
std::vector<Finding> analyze_javascript(const std::string& relative_path,
                                         const std::string& content);

}  // namespace aegis
