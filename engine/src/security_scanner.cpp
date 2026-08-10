#include "aegis/security_scanner.hpp"

#include <fstream>
#include <sstream>
#include <unordered_set>

#include "aegis/aho_corasick.hpp"
#include "aegis/hashing.hpp"

namespace aegis {

namespace {

struct SecurityRule {
  std::string pattern;       // literal substring matched by Aho-Corasick
  std::string rule_id;
  std::string title;
  std::string description;
  FindingSeverity severity;
  std::string cwe;
  double confidence;
};

// Fixed rule set. Deliberately literal substrings (no regex) so the whole
// set can be matched in a single Aho-Corasick pass per file.
const std::vector<SecurityRule>& security_rules() {
  static const std::vector<SecurityRule> rules = {
      {"AKIA", "AEGIS-SEC-001", "Potential hardcoded AWS access key",
       "A literal string matching the AWS Access Key ID prefix (AKIA) was "
       "found in source. Access keys must never be committed; use "
       "environment variables or a secrets manager instead.",
       FindingSeverity::Critical, "CWE-798", 0.7},
      {"-----BEGIN RSA PRIVATE KEY-----", "AEGIS-SEC-002",
       "Hardcoded RSA private key",
       "A PEM-encoded RSA private key block was found committed to source. "
       "Private keys must be stored outside version control.",
       FindingSeverity::Critical, "CWE-798", 0.95},
      {"-----BEGIN PRIVATE KEY-----", "AEGIS-SEC-003",
       "Hardcoded private key",
       "A PEM-encoded private key block was found committed to source.",
       FindingSeverity::Critical, "CWE-798", 0.95},
      {"eval(", "AEGIS-SEC-004", "Use of eval()",
       "eval() executes arbitrary strings as code and is a common vector "
       "for injection vulnerabilities when fed any untrusted input.",
       FindingSeverity::High, "CWE-95", 0.5},
      {"child_process.exec(", "AEGIS-SEC-005", "Unsanitized shell execution",
       "child_process.exec() runs a full shell command string; if any part "
       "of the command is built from untrusted input this is a command-"
       "injection risk. Prefer execFile()/spawn() with an argument array.",
       FindingSeverity::High, "CWE-78", 0.5},
      {"process.env.NODE_TLS_REJECT_UNAUTHORIZED", "AEGIS-SEC-006",
       "TLS certificate validation may be disabled",
       "Setting NODE_TLS_REJECT_UNAUTHORIZED disables TLS certificate "
       "verification for the whole process, exposing all outbound HTTPS "
       "connections to man-in-the-middle attacks.",
       FindingSeverity::High, "CWE-295", 0.6},
      {"Math.random()", "AEGIS-SEC-007", "Non-cryptographic randomness",
       "Math.random() is not cryptographically secure. If this value is "
       "used for a token, session id, or password reset code, switch to a "
       "CSPRNG (crypto.randomBytes / Web Crypto getRandomValues).",
       FindingSeverity::Medium, "CWE-338", 0.3},
      {"password", "AEGIS-SEC-008", "Possible plaintext password reference",
       "A literal occurrence of the word 'password' was found; verify this "
       "is not a hardcoded credential or plaintext-stored password field.",
       FindingSeverity::Low, "CWE-256", 0.15},
      {"TODO: security", "AEGIS-SEC-009", "Unresolved security TODO",
       "A TODO comment explicitly flagging a security concern was left "
       "unresolved in the codebase.",
       FindingSeverity::Info, "", 0.9},
      {"DEBUG = True", "AEGIS-SEC-010", "Debug mode may be enabled",
       "Debug mode left enabled can leak stack traces, source code, and "
       "environment details to end users in production.",
       FindingSeverity::Medium, "CWE-489", 0.4},
  };
  return rules;
}

std::string read_file(const std::string& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream.is_open()) return {};
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

int line_number_for_offset(const std::string& text, size_t offset) {
  int line = 1;
  for (size_t i = 0; i < offset && i < text.size(); ++i) {
    if (text[i] == '\n') ++line;
  }
  return line;
}

std::string extract_snippet(const std::string& text, int line) {
  std::istringstream stream(text);
  std::string current_line;
  int idx = 0;
  while (std::getline(stream, current_line)) {
    ++idx;
    if (idx == line) {
      if (current_line.size() > 200) current_line = current_line.substr(0, 200) + "...";
      return current_line;
    }
  }
  return {};
}

}  // namespace

std::vector<Finding> scan_for_security_findings(const std::string& /*root_dir*/,
                                                  const std::vector<SourceFile>& files) {
  std::vector<Finding> findings;

  std::vector<std::string> patterns;
  patterns.reserve(security_rules().size());
  for (const auto& rule : security_rules()) patterns.push_back(rule.pattern);

  // Built once and reused across every file in the repository — this is
  // exactly the performance case Aho-Corasick exists for: matching many
  // patterns against many haystacks without re-scanning per pattern.
  const AhoCorasickAutomaton automaton(patterns);

  // Skip files that clearly cannot contain literal secrets or code
  // patterns worth reporting on (binary-ish / lockfile-ish extensions),
  // matching the same text-extension allow-list philosophy as the walker.
  static const std::unordered_set<std::string> scannable_extensions = {
      ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rb", ".go",
      ".rs", ".java", ".kt", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs",
      ".php", ".swift", ".sh", ".bash", ".yml", ".yaml", ".env", ".json",
      ".md",
  };

  for (const auto& file : files) {
    if (scannable_extensions.count(file.extension) == 0) continue;
    if (file.size_bytes > 2ULL * 1024 * 1024) continue;  // same cap as the walker

    const std::string content = read_file(file.absolute_path);
    if (content.empty()) continue;

    const auto matches = automaton.search(content);
    // De-duplicate per (rule, line) within a single file — a pattern
    // repeated many times on the same line (e.g. "password" appearing
    // twice) should produce one finding, not one per occurrence.
    std::unordered_set<std::string> seen;

    for (const auto& match : matches) {
      const auto& rule = security_rules()[match.pattern_index];
      const int line = line_number_for_offset(content, match.end_offset);
      const std::string dedupe_key = rule.rule_id + "#" + std::to_string(line);
      if (!seen.insert(dedupe_key).second) continue;

      Finding finding;
      finding.rule_id = rule.rule_id;
      finding.category = FindingCategory::Security;
      finding.severity = rule.severity;
      finding.title = rule.title;
      finding.description = rule.description;
      finding.file_path = file.relative_path;
      finding.start_line = line;
      finding.end_line = line;
      finding.cwe = rule.cwe;
      finding.confidence = rule.confidence;
      finding.snippet = extract_snippet(content, line);
      finding.fingerprint = fnv1a_hash_hex(
          rule.rule_id + "|" + file.relative_path + "|" + std::to_string(line));
      findings.push_back(std::move(finding));
    }
  }

  return findings;
}

}  // namespace aegis
