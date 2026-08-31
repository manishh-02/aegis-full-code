#include "aegis/python_analyzer.hpp"

#include <algorithm>
#include <regex>
#include <sstream>
#include <unordered_set>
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

std::vector<std::string> split_lines(const std::string& content) {
  std::vector<std::string> lines;
  std::istringstream stream(content);
  std::string line;
  while (std::getline(stream, line)) lines.push_back(line);
  return lines;
}

bool is_comment_line(const std::string& line) {
  const size_t first_non_ws = line.find_first_not_of(" \t");
  return first_non_ws != std::string::npos && line[first_non_ws] == '#';
}

// Given the full set of lines and the line index + column of the opening
// '(' of a call expression, return the (0-based, inclusive) line index
// where that call's parentheses balance back to zero — i.e. the line
// that closes the call, possibly several lines later. This lets a
// multi-line call such as:
//     session.execute(
//         text(f"""
//             ... {code} ...
//         """)).first()
// be treated as one statement unit when looking for a "dynamic
// construction" signal that doesn't live on the same physical line as
// the sink call itself. This is the same "AST-lite" span-tracking idea
// used by find_function_spans() for C/C++ (brace-balance instead of
// paren-balance) — see docs/DECISIONS.md ("2026-08-30"). Capped at a
// small number of lines to bound cost and avoid runaway on malformed or
// pathological input.
int find_statement_end_line(const std::vector<std::string>& lines, int start_line,
                             size_t start_col) {
  int balance = 0;
  bool opened = false;
  const int max_lines = 20;
  const int last = std::min(static_cast<int>(lines.size()) - 1, start_line + max_lines - 1);
  for (int i = start_line; i <= last; ++i) {
    const std::string& l = lines[i];
    size_t col = (i == start_line) ? start_col : 0;
    for (; col < l.size(); ++col) {
      if (l[col] == '(') {
        balance++;
        opened = true;
      } else if (l[col] == ')') {
        balance--;
      }
    }
    if (opened && balance <= 0) return i;
  }
  return last;
}

std::string join_lines(const std::vector<std::string>& lines, int first, int last) {
  std::string out;
  for (int i = first; i <= last && i < static_cast<int>(lines.size()); ++i) {
    out += lines[i];
    out += '\n';
  }
  return out;
}

std::string trim(const std::string& s) {
  const size_t begin = s.find_first_not_of(" \t\r");
  if (begin == std::string::npos) return "";
  const size_t end = s.find_last_not_of(" \t\r");
  return s.substr(begin, end - begin + 1);
}

// Scans `from pickle import a, b as c, ...` statements and returns the
// set of *local* identifier names bound to pickle's loads()/load()
// functions in this file. This lets AEGIS-PY-003 catch bare
// `loads(untrusted)` calls in files that wrote `from pickle import
// loads` instead of `import pickle` — a real pattern found while
// testing against manuelz120/extremely-vulnerable-flask-app's
// routes/account.py (`from pickle import dumps, loads` then a bare
// `loads(b64decode(preferences))` call further down the file).
std::unordered_set<std::string> collect_bare_pickle_deserialize_names(
    const std::vector<std::string>& lines) {
  std::unordered_set<std::string> names;
  static const std::regex import_re(R"(^\s*from\s+pickle\s+import\s+(.+)$)");
  static const std::regex token_re(R"(\s*(\w+)(?:\s+as\s+(\w+))?\s*)");

  for (const auto& line : lines) {
    std::smatch import_match;
    if (!std::regex_match(line, import_match, import_re)) continue;

    std::string rest = import_match[1].str();
    // Strip a trailing comment, if any.
    const size_t hash_pos = rest.find('#');
    if (hash_pos != std::string::npos) rest = rest.substr(0, hash_pos);

    std::stringstream tokens(rest);
    std::string token;
    while (std::getline(tokens, token, ',')) {
      std::smatch token_match;
      if (!std::regex_match(token, token_match, token_re)) continue;
      const std::string original_name = token_match[1].str();
      const std::string alias = token_match[2].str();
      if (original_name == "loads" || original_name == "load") {
        names.insert(alias.empty() ? original_name : alias);
      }
    }
  }
  return names;
}

}  // namespace

std::vector<Finding> analyze_python(const std::string& relative_path,
                                     const std::string& content) {
  std::vector<Finding> findings;
  const std::vector<std::string> lines = split_lines(content);
  const int n = static_cast<int>(lines.size());

  // --- AEGIS-PY-001: SQL injection via dynamically-built query --------
  // Sink names cover both raw DB-API cursors (cursor/cur/db/conn/
  // connection.execute) and SQLAlchemy's session.execute(), which is the
  // real-world shape found in manuelz120/extremely-vulnerable-flask-app's
  // routes/signup.py (session.execute(text(f"""..."""))).
  static const std::regex sql_sink_re(
      R"(\b(?:cursor|cur|db|conn|connection|session)\s*\.\s*execute(?:many)?\s*\()");
  static const std::vector<std::regex> dynamic_construction = {
      std::regex(R"(\bf['"])"),               // f-string
      std::regex(R"(['"]\s*\+|\+\s*['"])"),    // string concatenation
      std::regex(R"(\.format\s*\()"),          // .format(...)
      std::regex(R"(['"]\s*%\s*\()"),          // old-style "..." % (...)
  };
  // Real-world false-positive fix, discovered via a genuine AI-generated
  // remediation for manuelz120/extremely-vulnerable-flask-app's
  // routes/signup.py: the correct SQLAlchemy fix for
  //     text(f"""SELECT id, code FROM {T} WHERE code = '{code}'""")
  // is
  //     text(f"""SELECT id, code FROM {T} WHERE code = :code"""), {"code": code}
  // — this STILL contains an f-string (legitimately interpolating the
  // static, non-user-controlled `RegistrationCode.__tablename__`), so the
  // plain f-string signal above would keep flagging an already-safe query
  // forever, making the finding unfixable in principle. The actual safety
  // signal is that the *value* comparison now uses a named bind
  // placeholder (`:code`) resolved via a separate bound-parameters dict
  // argument (`{"code": code}`) passed to execute()/text(), rather than
  // being interpolated directly into the SQL text. Require BOTH signals
  // together (not just one) so a bare `:code` appearing coincidentally in
  // SQL (e.g. a time literal) without an actual bound-params dict still
  // gets flagged.
  static const std::regex named_bind_placeholder_re(R"(:[A-Za-z_]\w+)");
  static const std::regex bound_params_dict_re(R"(,\s*\{)");

  // --- AEGIS-PY-002: command injection -------------------------------
  static const std::regex os_system_re(R"(\bos\.\s*system\s*\()");
  static const std::regex subprocess_shell_re(
      R"(\bsubprocess\.\s*(?:call|run|Popen|check_output|check_call)\s*\()");
  static const std::regex shell_true_re(R"(shell\s*=\s*True)");

  // --- AEGIS-PY-003: insecure deserialization ------------------------
  static const std::regex yaml_load_re(R"(\byaml\.\s*load\s*\()");
  static const std::regex safe_loader_re(R"(SafeLoader|Loader\s*=\s*yaml\.SafeLoader)");
  static const std::regex pickle_re(R"(\bpickle\.\s*(?:loads|load)\s*\()");

  // --- AEGIS-PY-004: path traversal via externally-influenced path ---
  static const std::regex open_call_re(R"(\bopen\s*\(([^)]*))");
  static const std::vector<std::regex> tainted_name_patterns = {
      std::regex(R"(request)", std::regex::icase),
      std::regex(R"(\breq\b)", std::regex::icase),
      std::regex(R"(user_input)", std::regex::icase),
      std::regex(R"(\bfilename\b)", std::regex::icase),
      std::regex(R"(\bargs\b)", std::regex::icase),
      std::regex(R"(\bparam)", std::regex::icase),
  };

  // Names locally bound to pickle's loads()/load() via
  // `from pickle import loads` (with or without an `as` alias) — used to
  // catch bare `loads(...)` calls that don't carry a `pickle.` prefix.
  const std::unordered_set<std::string> bare_pickle_names =
      collect_bare_pickle_deserialize_names(lines);

  for (int idx = 0; idx < n; ++idx) {
    const std::string& line = lines[idx];
    const int line_no = idx + 1;

    // Skip lines that are pure comments — reduces false positives from
    // example code left in docstrings/comments.
    if (is_comment_line(line)) continue;

    // --- AEGIS-PY-001 -------------------------------------------------
    // Treat the sink call as a single statement spanning however many
    // lines its parentheses take to balance (see find_statement_end_line
    // above), then look for a dynamic-construction signal anywhere in
    // that span — not just on the sink's own line. This is what lets a
    // multi-line `session.execute(text(f"""..."""))` be recognized as
    // one unit instead of requiring the f-string marker to sit on the
    // exact same physical line as `.execute(`.
    std::smatch sink_match;
    if (std::regex_search(line, sink_match, sql_sink_re)) {
      const size_t open_paren_col =
          static_cast<size_t>(sink_match.position(0)) + sink_match.length(0) - 1;
      const int end_line = find_statement_end_line(lines, idx, open_paren_col);
      const std::string statement = join_lines(lines, idx, end_line);
      const bool uses_named_bind_placeholder =
          std::regex_search(statement, named_bind_placeholder_re);
      const bool passes_bound_params_dict =
          std::regex_search(statement, bound_params_dict_re);
      const bool safely_parameterized =
          uses_named_bind_placeholder && passes_bound_params_dict;
      if (matches_any(statement, dynamic_construction) && !safely_parameterized) {
        findings.push_back(make_finding(
            "AEGIS-PY-001", "SQL injection via dynamically-built query",
            "A database query is built by concatenating/formatting a string "
            "directly into an execute()/executemany() call (including "
            "SQLAlchemy's session.execute(text(...))) rather than using "
            "parameterized placeholders/bound parameters. If any part of "
            "the interpolated value can be influenced by a user, this "
            "allows arbitrary SQL injection (CWE-89). Use parameterized "
            "queries instead, e.g. cursor.execute(\"SELECT * FROM t WHERE "
            "id = %s\", (value,)) or session.execute(text(\"... WHERE id = "
            ":id\"), {\"id\": value}).",
            FindingSeverity::Critical, "CWE-89", 0.6, relative_path, line_no,
            trim(line)));
      }
    }

    const bool dynamic = matches_any(line, dynamic_construction);
    if (std::regex_search(line, os_system_re) && dynamic) {
      findings.push_back(make_finding(
          "AEGIS-PY-002", "Command injection via os.system()",
          "os.system() is called with a command string built by "
          "concatenation/formatting rather than a fixed literal. If any "
          "interpolated value can be influenced by a user this allows "
          "arbitrary shell command injection (CWE-78). Use "
          "subprocess.run([...], shell=False) with an argument list "
          "instead of building a shell command string.",
          FindingSeverity::Critical, "CWE-78", 0.6, relative_path, line_no, line));
    }
    if (std::regex_search(line, subprocess_shell_re) &&
        std::regex_search(line, shell_true_re) && dynamic) {
      findings.push_back(make_finding(
          "AEGIS-PY-002", "Command injection via subprocess with shell=True",
          "A subprocess.* call uses shell=True together with a command "
          "string built by concatenation/formatting rather than a fixed "
          "literal or argument list. shell=True passes the string through "
          "a real shell, so any interpolated value that can be influenced "
          "by a user allows arbitrary command injection (CWE-78). Pass an "
          "argument list with shell=False (the default) instead.",
          FindingSeverity::Critical, "CWE-78", 0.6, relative_path, line_no, line));
    }

    if (std::regex_search(line, yaml_load_re) && !std::regex_search(line, safe_loader_re)) {
      findings.push_back(make_finding(
          "AEGIS-PY-003", "Insecure deserialization via yaml.load() without SafeLoader",
          "yaml.load() without an explicit Loader argument can construct "
          "arbitrary Python objects from the input, including ones with "
          "side-effecting constructors — deserializing untrusted YAML this "
          "way allows arbitrary code execution (CWE-502). Use "
          "yaml.safe_load() or yaml.load(data, Loader=yaml.SafeLoader) "
          "instead.",
          FindingSeverity::High, "CWE-502", 0.65, relative_path, line_no, line));
    }
    if (std::regex_search(line, pickle_re)) {
      findings.push_back(make_finding(
          "AEGIS-PY-003", "Insecure deserialization via pickle",
          "pickle.load()/pickle.loads() executes arbitrary code embedded in "
          "the pickled stream during deserialization. Unpickling data from "
          "an untrusted source is equivalent to running arbitrary code "
          "supplied by that source (CWE-502). Use a safe serialization "
          "format (e.g. JSON) for any data that isn't fully trusted.",
          FindingSeverity::High, "CWE-502", 0.5, relative_path, line_no, line));
    } else if (!bare_pickle_names.empty()) {
      // Bare `loads(...)`/`load(...)` call bound via
      // `from pickle import loads` — requires the match not be preceded
      // by a '.' (which would mean it's some_other_module.loads(), not
      // the bare imported name) or by a word character (which would mean
      // it's part of a longer identifier like `reloads(`). std::regex's
      // ECMAScript flavor has no lookbehind, so this is expressed as "the
      // character before the name is either the start of the line or
      // something that is neither a dot nor a word character".
      for (const auto& name : bare_pickle_names) {
        const std::regex bare_call_re("(?:^|[^.\\w])(" + name + ")\\s*\\(");
        if (std::regex_search(line, bare_call_re)) {
          findings.push_back(make_finding(
              "AEGIS-PY-003", "Insecure deserialization via pickle (bare import)",
              "This file imports pickle's " + name + "() directly (`from "
              "pickle import ...`) and calls it without the `pickle.` "
              "prefix. Like pickle.loads()/pickle.load(), this executes "
              "arbitrary code embedded in the pickled stream during "
              "deserialization — unpickling data from an untrusted source "
              "is equivalent to running arbitrary code supplied by that "
              "source (CWE-502). Use a safe serialization format (e.g. "
              "JSON) for any data that isn't fully trusted.",
              FindingSeverity::High, "CWE-502", 0.5, relative_path, line_no, line));
          break;
        }
      }
    }

    std::smatch open_match;
    if (std::regex_search(line, open_match, open_call_re)) {
      const std::string args_text = open_match[1].str();
      if (matches_any(args_text, tainted_name_patterns)) {
        findings.push_back(make_finding(
            "AEGIS-PY-004", "Possible path traversal via unsanitized file path",
            "open() is called with a path argument whose name suggests it "
            "may come from external/user-controlled input (e.g. a request "
            "parameter or filename field). If the value isn't validated to "
            "reject '..' segments and absolute paths, an attacker can "
            "traverse outside the intended directory and read/write "
            "arbitrary files (CWE-22). Validate/normalize the path (e.g. "
            "os.path.realpath + a prefix check against the intended base "
            "directory) before using it in open().",
            FindingSeverity::Medium, "CWE-22", 0.4, relative_path, line_no, line));
      }
    }
  }

  return findings;
}

}  // namespace aegis
