#include "aegis/javascript_analyzer.hpp"

#include <regex>
#include <sstream>
#include <vector>

#include "aegis/hashing.hpp"

namespace aegis {

namespace {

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

bool matches_any(const std::string& text, const std::vector<std::regex>& patterns) {
  for (const auto& pattern : patterns) {
    if (std::regex_search(text, pattern)) return true;
  }
  return false;
}

}  // namespace

std::vector<Finding> analyze_javascript(const std::string& relative_path,
                                         const std::string& content) {
  std::vector<Finding> findings;

  // --- AEGIS-JS-001: SQL injection via dynamically-built query --------
  static const std::regex sql_sink_re(
      R"(\b(?:db|connection|conn|pool|client)\s*\.\s*query\s*\()");
  static const std::vector<std::regex> dynamic_construction = {
      std::regex(R"(`[^`]*\$\{)"),              // template literal interpolation
      std::regex(R"(['"]\s*\+|\+\s*['"])"),      // string concatenation
  };

  // --- AEGIS-JS-002: path traversal --------------------------------
  static const std::regex fs_sink_re(
      R"(\bfs\s*\.\s*(?:readFile(?:Sync)?|writeFile(?:Sync)?|createReadStream|createWriteStream|unlink(?:Sync)?|readdir(?:Sync)?)\s*\()");
  static const std::vector<std::regex> user_input_patterns = {
      std::regex(R"(req\s*\.\s*params)"),
      std::regex(R"(req\s*\.\s*query)"),
      std::regex(R"(req\s*\.\s*body)"),
      std::regex(R"(req\s*\.\s*headers)"),
  };

  // --- AEGIS-JS-003: insecure deserialization ------------------------
  static const std::regex unserialize_re(R"(\bunserialize\s*\()");
  static const std::regex json_parse_then_eval_re(
      R"(eval\s*\(\s*(?:JSON\.parse|.*serialize))");

  // --- AEGIS-JS-004: prototype pollution -----------------------------
  static const std::regex merge_sink_re(
      R"(\b(?:Object\.assign|_\.merge|merge|deepMerge|extend)\s*\(\s*\{?\s*\}?\s*,?\s*[\w.]*req\.body)");

  // --- AEGIS-JS-005: NoSQL injection via $where with interpolation ---
  // Real-world pattern found by testing against OWASP/NodeGoat's
  // app/data/allocations-dao.js: `{$where: `this.userId == ${parsedUserId}
  // && this.stocks > '${threshold}'`}`. MongoDB's $where operator runs
  // its string value as raw JavaScript against every document, so any
  // interpolated value that can be influenced by a user allows arbitrary
  // NoSQL/JS injection (CWE-943), the NoSQL analogue of AEGIS-JS-001's
  // SQL injection check.
  static const std::regex where_sink_re(R"(\$where\s*:)");

  std::istringstream stream(content);
  std::string line;
  int line_no = 0;
  // Tracks whether the scan is currently inside a /* ... */ block comment
  // that opened on an earlier line and hasn't closed yet. Without this,
  // dead/example code left inside a block comment (e.g. NodeGoat's
  // allocations-dao.js, which has an entire commented-out $where example
  // wrapped in /* ... */ with no per-line '//' or '*' prefix) would be
  // scanned as if it were live code, producing a false positive. This
  // is a simple state machine, not a real tokenizer/lexer, so it does
  // not attempt to understand '/*'/'*/' appearing inside string/template
  // literals — an intentionally disclosed limitation consistent with the
  // rest of this heuristic ("AST-lite") analyzer.
  bool in_block_comment = false;
  while (std::getline(stream, line)) {
    ++line_no;

    if (in_block_comment) {
      const size_t close_pos = line.find("*/");
      if (close_pos == std::string::npos) continue;
      in_block_comment = false;
      // Continue scanning whatever remains on the line after the '*/'.
      line = line.substr(close_pos + 2);
    }

    const size_t first_non_ws = line.find_first_not_of(" \t");
    if (first_non_ws != std::string::npos &&
        (line.compare(first_non_ws, 2, "//") == 0 || line.compare(first_non_ws, 1, "*") == 0)) {
      continue;
    }

    const size_t open_pos = line.find("/*");
    if (open_pos != std::string::npos) {
      const size_t close_pos = line.find("*/", open_pos + 2);
      if (close_pos == std::string::npos) {
        // Block comment opens here and doesn't close on this same line —
        // scan only the portion before it, then suppress subsequent
        // lines until the closing '*/' is found.
        line = line.substr(0, open_pos);
        in_block_comment = true;
      } else {
        // Single-line /* ... */ — remove it and keep scanning the rest
        // of the line (handles e.g. `foo(/* comment */ bar)`).
        line = line.substr(0, open_pos) + line.substr(close_pos + 2);
      }
    }

    if (std::regex_search(line, sql_sink_re) && matches_any(line, dynamic_construction)) {
      findings.push_back(make_finding(
          "AEGIS-JS-001", "SQL injection via dynamically-built query",
          "A database query is built using template-literal interpolation "
          "or string concatenation directly inside a .query() call rather "
          "than using parameterized placeholders. If any interpolated "
          "value can be influenced by a user, this allows arbitrary SQL "
          "injection (CWE-89). Use parameterized queries instead, e.g. "
          "db.query('SELECT * FROM t WHERE id = ?', [value]).",
          FindingSeverity::Critical, "CWE-89", 0.6, relative_path, line_no, line));
    }

    if (std::regex_search(line, fs_sink_re) && matches_any(line, user_input_patterns)) {
      findings.push_back(make_finding(
          "AEGIS-JS-002", "Path traversal via unsanitized file path from request",
          "A filesystem operation (fs.readFile/writeFile/etc.) is called "
          "with a path argument derived directly from req.params/req.query/"
          "req.body/req.headers. Without validating the value to reject "
          "'..' segments and absolute paths, an attacker can traverse "
          "outside the intended directory and read/write arbitrary files "
          "(CWE-22). Validate and normalize the path (e.g. path.resolve() "
          "plus a prefix check against the intended base directory) before "
          "passing it to the filesystem call.",
          FindingSeverity::Medium, "CWE-22", 0.4, relative_path, line_no, line));
    }

    if (std::regex_search(line, unserialize_re)) {
      findings.push_back(make_finding(
          "AEGIS-JS-003", "Insecure deserialization via unserialize()",
          "unserialize()-style deserialization (e.g. the node-serialize "
          "package) can reconstruct objects with attacker-controlled "
          "Immediately Invoked Function Expressions embedded in the "
          "serialized payload, leading to arbitrary code execution when "
          "deserializing untrusted input (CWE-502). Use JSON.parse() with "
          "a plain-data schema instead of a deserializer that can "
          "reconstruct executable code.",
          FindingSeverity::High, "CWE-502", 0.55, relative_path, line_no, line));
    }
    if (std::regex_search(line, json_parse_then_eval_re)) {
      findings.push_back(make_finding(
          "AEGIS-JS-003", "Insecure deserialization via eval() of parsed data",
          "Parsed data is passed into eval(), which executes it as "
          "arbitrary JavaScript. If the parsed data originates from an "
          "untrusted source this is equivalent to running attacker-"
          "controlled code (CWE-502). Do not eval() deserialized data; "
          "work with the parsed plain object/array directly.",
          FindingSeverity::High, "CWE-502", 0.5, relative_path, line_no, line));
    }

    if (std::regex_search(line, where_sink_re) && matches_any(line, dynamic_construction)) {
      findings.push_back(make_finding(
          "AEGIS-JS-005", "NoSQL injection via $where with dynamic construction",
          "A MongoDB $where clause's value is built using template-literal "
          "interpolation or string concatenation. $where executes its "
          "string as raw JavaScript against every document in the "
          "collection, so if any interpolated value can be influenced by "
          "a user, this allows arbitrary NoSQL/JavaScript injection "
          "(CWE-943). Avoid $where entirely for user-influenced values; "
          "use standard query operators (e.g. {field: {$gt: value}}) with "
          "properly-typed/validated inputs instead.",
          FindingSeverity::Critical, "CWE-943", 0.6, relative_path, line_no, line));
    }

    if (std::regex_search(line, merge_sink_re)) {
      findings.push_back(make_finding(
          "AEGIS-JS-004", "Possible prototype pollution via unguarded merge of req.body",
          "req.body is merged/assigned directly into an object without "
          "denying '__proto__'/'constructor.prototype' keys first. A "
          "malicious request body containing a '__proto__' key can "
          "pollute Object.prototype for the whole process, potentially "
          "leading to denial of service or, in some codebases, privilege "
          "escalation (CWE-1321). Use a merge utility with prototype-"
          "pollution protection, or explicitly filter out '__proto__' and "
          "'constructor' keys before merging untrusted input.",
          FindingSeverity::Medium, "CWE-1321", 0.35, relative_path, line_no, line));
    }
  }

  return findings;
}

}  // namespace aegis
