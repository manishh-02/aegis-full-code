#include "aegis/cpp_analyzer.hpp"

#include <regex>
#include <sstream>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "aegis/function_spans.hpp"
#include "aegis/hashing.hpp"

namespace aegis {

namespace {

std::vector<std::string> split_lines(const std::string& content) {
  std::vector<std::string> lines;
  std::istringstream stream(content);
  std::string line;
  while (std::getline(stream, line)) lines.push_back(line);
  return lines;
}

Finding make_finding(const std::string& rule_id, const std::string& title,
                      const std::string& description, FindingSeverity severity,
                      const std::string& cwe, double confidence,
                      const std::string& relative_path, int line,
                      const std::string& snippet) {
  Finding finding;
  finding.rule_id = rule_id;
  finding.category = FindingCategory::Security;
  finding.severity = severity;
  finding.title = title;
  finding.description = description;
  finding.file_path = relative_path;
  finding.start_line = line;
  finding.end_line = line;
  finding.cwe = cwe;
  finding.confidence = confidence;
  finding.snippet = snippet;
  finding.fingerprint =
      fnv1a_hash_hex(rule_id + "|" + relative_path + "|" + std::to_string(line));
  return finding;
}

// ---------------------------------------------------------------------------
// AEGIS-CPP-001 / AEGIS-CPP-002: use-after-free / double-free.
//
// Within a single function body span, tracks pointer variables that have
// been passed to free()/delete/delete[]. A later free() of the SAME
// variable (without an intervening reassignment) is a double-free
// (CWE-415). A later dereference (`p->`, `*p`, `p[`) of the same variable
// (again without an intervening reassignment) is a use-after-free
// (CWE-416). Reassignment (`p = ...`, but not `p == ...`) resets the
// tracked state, since the pointer no longer refers to the freed memory.
//
// Limitation (see cpp_analyzer.hpp): scoped to a single function span; a
// free in one function and a use in another (e.g. via a dangling
// reference/return) is not tracked.
// ---------------------------------------------------------------------------
void analyze_use_after_free_and_double_free(const std::string& relative_path,
                                             const std::vector<std::string>& lines,
                                             int start_line, int end_line,
                                             std::vector<Finding>& out) {
  static const std::regex free_re(R"(\bfree\s*\(\s*(\w+)\s*\))");
  static const std::regex delete_re(R"(\bdelete\s*(?:\[\s*\])?\s*(\w+)\b)");
  static const std::regex reassign_re(R"(\b(\w+)\s*=(?!=))");
  static const std::regex arrow_use_re(R"(\b(\w+)\s*->)");
  static const std::regex star_use_re(R"(\*\s*(\w+)\b)");
  static const std::regex index_use_re(R"(\b(\w+)\s*\[)");

  // var -> line it was freed on (absent = not currently tracked as freed).
  std::unordered_map<std::string, int> freed_at;

  for (int line_no = start_line; line_no <= end_line && line_no <= static_cast<int>(lines.size());
       ++line_no) {
    const std::string& line = lines[line_no - 1];

    // 1. Reassignment resets tracking for that variable — it no longer
    //    points at the freed block. Processed first so `p = malloc(...);`
    //    on the very same line a stale entry exists is handled correctly.
    {
      auto begin = std::sregex_iterator(line.begin(), line.end(), reassign_re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        freed_at.erase((*it)[1].str());
      }
    }

    // 2. free()/delete calls: double-free check, then record as freed.
    for (const auto* re : {&free_re, &delete_re}) {
      auto begin = std::sregex_iterator(line.begin(), line.end(), *re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        const std::string var = (*it)[1].str();
        auto existing = freed_at.find(var);
        if (existing != freed_at.end()) {
          out.push_back(make_finding(
              "AEGIS-CPP-002", "Double-free of '" + var + "'",
              "'" + var + "' was already freed on line " +
                  std::to_string(existing->second) +
                  " and is freed again here without an intervening "
                  "reassignment. Freeing the same pointer twice corrupts "
                  "the heap allocator's internal bookkeeping and is a "
                  "well-known exploitable memory-safety bug (CWE-415). Set "
                  "the pointer to nullptr immediately after freeing it, or "
                  "restructure ownership so each allocation is freed "
                  "exactly once.",
              FindingSeverity::High, "CWE-415", 0.55, relative_path, line_no,
              line));
        }
        freed_at[var] = line_no;
      }
    }

    // 3. Dereference-style usage of an already-freed variable.
    std::unordered_set<std::string> flagged_this_line;
    for (const auto* re : {&arrow_use_re, &star_use_re, &index_use_re}) {
      auto begin = std::sregex_iterator(line.begin(), line.end(), *re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        const std::string var = (*it)[1].str();
        auto existing = freed_at.find(var);
        if (existing == freed_at.end()) continue;
        if (!flagged_this_line.insert(var).second) continue;  // one finding/line/var
        out.push_back(make_finding(
            "AEGIS-CPP-001", "Use-after-free of '" + var + "'",
            "'" + var + "' was freed on line " +
                std::to_string(existing->second) +
                " and is dereferenced again here without an intervening "
                "reassignment. Accessing memory after it has been freed is "
                "undefined behavior and a classic exploitable "
                "memory-corruption vulnerability (CWE-416): the freed "
                "block may already have been reused by another "
                "allocation. Do not access '" + var +
                "' after freeing it; set it to nullptr immediately after "
                "free() to make accidental reuse crash loudly instead of "
                "silently corrupting memory.",
            FindingSeverity::Critical, "CWE-416", 0.55, relative_path, line_no,
            line));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// AEGIS-CPP-003: off-by-one buffer overflow via a `<=` loop bound that
// matches a fixed-size buffer's declared numeric-literal capacity.
//
// Example this specifically catches (a real fixture already present in
// this codebase's own test suite, see test_security_scanner.cpp):
//   int* arr = new int[5];
//   for (int i = 0; i <= 5; i++) { arr[i] = i; }
// `arr` has capacity 5 (valid indices 0..4), but the loop runs i=0..5
// inclusive, writing one element past the end on the final iteration
// (CWE-787 out-of-bounds write / CWE-193 off-by-one).
//
// Limitation (see cpp_analyzer.hpp): only a numeric-literal loop bound
// that matches a numeric-literal declared array size is recognized; a
// bound expressed via `sizeof(buf)`, a named constant, or a variable is
// not resolved.
// ---------------------------------------------------------------------------
void analyze_off_by_one_buffer_overflow(const std::string& relative_path,
                                         const std::vector<std::string>& lines,
                                         int start_line, int end_line,
                                         std::vector<Finding>& out) {
  static const std::regex stack_array_decl_re(
      R"(\b[\w:<>,\s\*&]+\s+(\w+)\s*\[\s*(\d+)\s*\]\s*;)");
  static const std::regex heap_array_decl_re(
      R"(\b(\w+)\s*=\s*new\s+[\w:]+\s*\[\s*(\d+)\s*\])");
  static const std::regex for_le_re(
      R"(for\s*\(\s*(?:int|size_t|unsigned|long|auto)?\s*(\w+)\s*=\s*0\s*;\s*\1\s*<=\s*(\d+)\s*;)");
  static const std::regex index_use_re(R"(\b(\w+)\s*\[\s*(\w+)\s*\])");

  // Declared fixed-size arrays: name -> capacity.
  std::unordered_map<std::string, int> array_capacity;
  for (int line_no = start_line; line_no <= end_line && line_no <= static_cast<int>(lines.size());
       ++line_no) {
    const std::string& line = lines[line_no - 1];
    std::smatch m;
    if (std::regex_search(line, m, stack_array_decl_re)) {
      array_capacity[m[1].str()] = std::stoi(m[2].str());
    }
    if (std::regex_search(line, m, heap_array_decl_re)) {
      array_capacity[m[1].str()] = std::stoi(m[2].str());
    }
  }

  if (array_capacity.empty()) return;  // nothing to correlate against

  for (int line_no = start_line; line_no <= end_line && line_no <= static_cast<int>(lines.size());
       ++line_no) {
    const std::string& line = lines[line_no - 1];
    std::smatch m;
    if (!std::regex_search(line, m, for_le_re)) continue;

    const std::string loop_var = m[1].str();
    const int bound = std::stoi(m[2].str());

    // Find the loop body extent via brace-depth tracking starting from
    // this line (the `{` may be on this line or a following one).
    int depth = 0;
    bool opened = false;
    int body_end = line_no;
    for (int scan_line = line_no; scan_line <= end_line && scan_line <= static_cast<int>(lines.size());
         ++scan_line) {
      for (char ch : lines[scan_line - 1]) {
        if (ch == '{') {
          ++depth;
          opened = true;
        } else if (ch == '}') {
          --depth;
          if (opened && depth == 0) {
            body_end = scan_line;
            goto body_found;
          }
        }
      }
    }
  body_found:

    for (int body_line = line_no; body_line <= body_end && body_line <= static_cast<int>(lines.size());
         ++body_line) {
      const std::string& body_text = lines[body_line - 1];
      auto begin = std::sregex_iterator(body_text.begin(), body_text.end(), index_use_re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        const std::string array_name = (*it)[1].str();
        const std::string index_name = (*it)[2].str();
        if (index_name != loop_var) continue;
        auto cap = array_capacity.find(array_name);
        if (cap == array_capacity.end()) continue;
        if (cap->second != bound) continue;  // bound must equal capacity exactly

        out.push_back(make_finding(
            "AEGIS-CPP-003",
            "Off-by-one buffer overflow indexing '" + array_name + "'",
            "'" + array_name + "' was declared with capacity " +
                std::to_string(cap->second) +
                " (valid indices 0.." + std::to_string(cap->second - 1) +
                "), but the loop on line " + std::to_string(line_no) +
                " uses `" + loop_var + " <= " + std::to_string(bound) +
                "`, which runs one iteration past the end of the array "
                "and writes/reads out of bounds on the final iteration "
                "(CWE-787 out-of-bounds access / CWE-193 off-by-one "
                "error). Change the loop condition to `" + loop_var + " < " +
                std::to_string(bound) + "`.",
            FindingSeverity::High, "CWE-787", 0.6, relative_path, body_line,
            body_text));
        // One finding per (array, loop) pair is enough — don't flag every
        // line inside the body that indexes the same array the same way.
        goto next_for_loop;
      }
    }
  next_for_loop:;
  }
}

}  // namespace

std::vector<Finding> analyze_cpp(const std::string& relative_path,
                                  const std::string& content) {
  std::vector<Finding> findings;
  const std::vector<std::string> lines = split_lines(content);
  if (lines.empty()) return findings;

  std::vector<FunctionSpan> spans = find_function_spans(content, relative_path);

  // If no function spans were detected at all (e.g. free-standing top-level
  // statements with no enclosing function signature the heuristic
  // recognizes), fall back to treating the whole file as one span so
  // top-level code is still analyzed rather than silently skipped.
  if (spans.empty()) {
    FunctionSpan whole_file;
    whole_file.start_line = 1;
    whole_file.end_line = static_cast<int>(lines.size());
    spans.push_back(whole_file);
  }

  for (const auto& span : spans) {
    if (span.start_line <= 0 || span.end_line < span.start_line) continue;
    analyze_use_after_free_and_double_free(relative_path, lines, span.start_line,
                                            span.end_line, findings);
    analyze_off_by_one_buffer_overflow(relative_path, lines, span.start_line,
                                        span.end_line, findings);
  }

  return findings;
}

}  // namespace aegis
