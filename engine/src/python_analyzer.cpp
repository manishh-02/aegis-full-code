#include "aegis/python_analyzer.hpp"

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

std::vector<Finding> analyze_python(const std::string& relative_path,
                                     const std::string& content) {
  std::vector<Finding> findings;

  // --- AEGIS-PY-001: SQL injection via dynamically-built query --------
  static const std::regex sql_sink_re(
      R"(\b(?:cursor|cur|db|conn|connection)\s*\.\s*execute(?:many)?\s*\()");
  static const std::vector<std::regex> dynamic_construction = {
      std::regex(R"(\bf['"])"),               // f-string
      std::regex(R"(['"]\s*\+|\+\s*['"])"),    // string concatenation
      std::regex(R"(\.format\s*\()"),          // .format(...)
      std::regex(R"(['"]\s*%\s*\()"),          // old-style "..." % (...)
  };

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

  std::istringstream stream(content);
  std::string line;
  int line_no = 0;
  while (std::getline(stream, line)) {
    ++line_no;

    // Skip lines that are pure comments — reduces false positives from
    // example code left in docstrings/comments.
    const size_t first_non_ws = line.find_first_not_of(" \t");
    if (first_non_ws != std::string::npos && line[first_non_ws] == '#') continue;

    if (std::regex_search(line, sql_sink_re) && matches_any(line, dynamic_construction)) {
      findings.push_back(make_finding(
          "AEGIS-PY-001", "SQL injection via dynamically-built query",
          "A database query is built by concatenating/formatting a string "
          "directly into cursor.execute()/executemany() rather than using "
          "parameterized placeholders. If any part of the interpolated "
          "value can be influenced by a user, this allows arbitrary SQL "
          "injection (CWE-89). Use parameterized queries instead, e.g. "
          "cursor.execute(\"SELECT * FROM t WHERE id = %s\", (value,)).",
          FindingSeverity::Critical, "CWE-89", 0.6, relative_path, line_no, line));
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
