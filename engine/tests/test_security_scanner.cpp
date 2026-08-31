// Regression test for the security-findings pipeline (Aho-Corasick rule
// engine over SecurityRule set, see src/security_scanner.cpp).
//
// This test exists to guard against exactly the class of bug that was
// reported and investigated in this session ("scans always return
// findingsCount: 0 even for vulnerable code"): it exercises
// scan_for_security_findings() directly, end-to-end, against real files on
// disk (the function reads file content via SourceFile::absolute_path, so
// in-memory-only fixtures would not exercise the real code path) — one
// fixture with obvious vulnerabilities (hardcoded AWS key, eval(), a
// plaintext "password" reference, non-crypto randomness) and one clean
// fixture with no matches. If the rule set, the Aho-Corasick automaton
// construction, or the file-reading logic ever regresses to produce zero
// findings for vulnerable input (or non-zero for clean input), this test
// fails the ctest gate baked into engine/Dockerfile's build step, which
// prevents the broken image from ever being deployed.
#include <cassert>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <set>
#include <string>

#include "aegis/security_scanner.hpp"
#include "aegis/types.hpp"

namespace fs = std::filesystem;

namespace {

// Writes `content` to `path`, creating parent directories as needed.
void write_file(const fs::path& path, const std::string& content) {
  fs::create_directories(path.parent_path());
  std::ofstream out(path, std::ios::binary);
  out << content;
}

aegis::SourceFile make_source_file(const fs::path& root, const std::string& relative) {
  aegis::SourceFile file;
  file.relative_path = relative;
  file.absolute_path = (root / relative).string();
  file.extension = fs::path(relative).extension().string();
  file.size_bytes = fs::file_size(root / relative);
  return file;
}

void test_vulnerable_file_produces_findings() {
  const fs::path root = fs::temp_directory_path() / "aegis_test_security_scanner_vuln";
  fs::remove_all(root);
  const std::string relative = "app.js";
  write_file(root / relative,
             "const AWS_KEY = \"AKIAIOSFODNN7EXAMPLE\";\n"
             "function login(user, pass) {\n"
             "  const password = \"hardcoded-super-secret-password\";\n"
             "  eval(\"console.log('debug')\");\n"
             "  return Math.random();\n"
             "}\n"
             "module.exports = { login };\n");

  const std::vector<aegis::SourceFile> files = {make_source_file(root, relative)};
  const auto findings = aegis::scan_for_security_findings(root.string(), files);

  // The exact regression this guards against: vulnerable code must NOT
  // produce zero findings.
  assert(!findings.empty());
  assert(findings.size() >= 4);  // AKIA, password, eval(, Math.random()

  std::set<std::string> rule_ids;
  for (const auto& finding : findings) {
    rule_ids.insert(finding.rule_id);
    assert(finding.category == aegis::FindingCategory::Security);
    assert(finding.file_path == relative);
    assert(finding.start_line > 0);
    assert(!finding.fingerprint.empty());
  }
  assert(rule_ids.count("AEGIS-SEC-001") == 1);  // AWS key
  assert(rule_ids.count("AEGIS-SEC-004") == 1);  // eval(
  assert(rule_ids.count("AEGIS-SEC-007") == 1);  // Math.random()
  assert(rule_ids.count("AEGIS-SEC-008") == 1);  // password

  fs::remove_all(root);
  std::cout << "[PASS] test_vulnerable_file_produces_findings" << std::endl;
}

void test_clean_file_produces_zero_findings() {
  const fs::path root = fs::temp_directory_path() / "aegis_test_security_scanner_clean";
  fs::remove_all(root);
  const std::string relative = "app.js";
  write_file(root / relative,
             "function add(a, b) {\n"
             "  return a + b;\n"
             "}\n"
             "function multiply(a, b) {\n"
             "  return a * b;\n"
             "}\n"
             "module.exports = { add, multiply };\n");

  const std::vector<aegis::SourceFile> files = {make_source_file(root, relative)};
  const auto findings = aegis::scan_for_security_findings(root.string(), files);

  assert(findings.empty());

  fs::remove_all(root);
  std::cout << "[PASS] test_clean_file_produces_zero_findings" << std::endl;
}

void test_non_scannable_extension_is_skipped() {
  // A ".png" file containing a literal AKIA-like string must not be
  // scanned — confirms the extension allow-list is enforced and doesn't
  // accidentally short-circuit into scanning everything (which would mask
  // a real bug) or nothing (which would cause the reported symptom).
  const fs::path root = fs::temp_directory_path() / "aegis_test_security_scanner_skip";
  fs::remove_all(root);
  const std::string relative = "image.png";
  write_file(root / relative, "AKIAIOSFODNN7EXAMPLE binary-ish content");

  const std::vector<aegis::SourceFile> files = {make_source_file(root, relative)};
  const auto findings = aegis::scan_for_security_findings(root.string(), files);

  assert(findings.empty());

  fs::remove_all(root);
  std::cout << "[PASS] test_non_scannable_extension_is_skipped" << std::endl;
}

void test_cpp_unbounded_string_functions_detected() {
  // Regression for the exact real-world case exercised in this session's
  // manual E2E test against github.com/manishh-02/newww's main.cpp: a
  // classic C/C++ stack buffer overflow via strcpy() into an
  // undersized fixed buffer. This is CWE-120/CWE-787, not a hardcoded
  // secret — a distinct rule category from the original 10-rule set.
  const fs::path root = fs::temp_directory_path() / "aegis_test_security_scanner_cpp_overflow";
  fs::remove_all(root);
  const std::string relative = "main.cpp";
  write_file(root / relative,
             "#include <iostream>\n"
             "#include <cstring>\n\n"
             "int main() {\n"
             "    int* arr = new int[5];\n\n"
             "    for (int i = 0; i <= 5; i++) {\n"
             "        arr[i] = i;\n"
             "    }\n\n"
             "    char src[] = \"This string is too long\";\n"
             "    char dest[5];\n\n"
             "    strcpy(dest, src);\n\n"
             "    delete[] arr;\n\n"
             "    return 0;\n"
             "}\n");

  const std::vector<aegis::SourceFile> files = {make_source_file(root, relative)};
  const auto findings = aegis::scan_for_security_findings(root.string(), files);

  assert(!findings.empty());
  bool found_strcpy = false;
  for (const auto& finding : findings) {
    if (finding.rule_id == "AEGIS-SEC-011") {
      found_strcpy = true;
      assert(finding.file_path == "main.cpp");
      assert(finding.start_line == 14);  // the strcpy(dest, src); line
      assert(finding.severity == aegis::FindingSeverity::High);
      assert(finding.cwe == "CWE-120");
    }
  }
  assert(found_strcpy);

  fs::remove_all(root);
  std::cout << "[PASS] test_cpp_unbounded_string_functions_detected" << std::endl;
}

void test_mixed_repository_only_flags_vulnerable_file() {
  // Regression for the exact multi-file scenario the real pipeline runs:
  // one clean file and one vulnerable file in the same repo snapshot must
  // produce findings ONLY for the vulnerable file, proving results aren't
  // accidentally merged, dropped, or attributed to the wrong file.
  const fs::path root = fs::temp_directory_path() / "aegis_test_security_scanner_mixed";
  fs::remove_all(root);
  write_file(root / "clean.js",
             "function greet(name) {\n  return 'hello ' + name;\n}\n");
  write_file(root / "vuln.js",
             "const key = \"AKIAIOSFODNN7EXAMPLE\";\nmodule.exports = key;\n");

  const std::vector<aegis::SourceFile> files = {
      make_source_file(root, "clean.js"),
      make_source_file(root, "vuln.js"),
  };
  const auto findings = aegis::scan_for_security_findings(root.string(), files);

  assert(findings.size() == 1);
  assert(findings[0].file_path == "vuln.js");
  assert(findings[0].rule_id == "AEGIS-SEC-001");

  fs::remove_all(root);
  std::cout << "[PASS] test_mixed_repository_only_flags_vulnerable_file" << std::endl;
}

}  // namespace

void run_security_scanner_tests() {
  test_vulnerable_file_produces_findings();
  test_clean_file_produces_zero_findings();
  test_non_scannable_extension_is_skipped();
  test_cpp_unbounded_string_functions_detected();
  test_mixed_repository_only_flags_vulnerable_file();
}
