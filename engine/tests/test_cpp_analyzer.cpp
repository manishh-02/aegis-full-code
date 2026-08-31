// Regression tests for the C/C++ "AST-lite" Layer 2 analyzer
// (src/cpp_analyzer.cpp): use-after-free, double-free, and off-by-one
// buffer overflow detection. Each detector gets a vulnerable fixture
// (must produce the expected finding) and a clean fixture (must produce
// zero findings for that rule) to guard against false positives, per
// this task's explicit regression-testing requirement.
#include <cassert>
#include <iostream>
#include <set>
#include <string>

#include "aegis/cpp_analyzer.hpp"
#include "aegis/types.hpp"

namespace {

void test_use_after_free_detected() {
  const std::string content =
      "void process(char* buf) {\n"
      "  char* data = (char*)malloc(64);\n"
      "  strcpy(data, buf);\n"
      "  free(data);\n"
      "  printf(\"%s\\n\", data);\n"  // no arrow/star/index use, won't hit
      "  data[0] = 'x';\n"            // use-after-free via index
      "}\n";

  const auto findings = aegis::analyze_cpp("uaf.cpp", content);

  bool found = false;
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-CPP-001") {
      found = true;
      assert(f.category == aegis::FindingCategory::Security);
      assert(f.file_path == "uaf.cpp");
      assert(f.start_line == 6);  // data[0] = 'x'; line
      assert(f.severity == aegis::FindingSeverity::Critical);
      assert(f.cwe == "CWE-416");
      assert(!f.fingerprint.empty());
    }
  }
  assert(found);
  std::cout << "[PASS] test_use_after_free_detected" << std::endl;
}

void test_use_after_free_not_flagged_when_reassigned() {
  // Clean fixture: pointer is freed, then reassigned before any further
  // use — must NOT be flagged (guards against a false positive that would
  // fire on every "free then later allocate again" pattern).
  const std::string content =
      "void process() {\n"
      "  char* data = (char*)malloc(64);\n"
      "  free(data);\n"
      "  data = (char*)malloc(32);\n"
      "  data[0] = 'x';\n"
      "}\n";

  const auto findings = aegis::analyze_cpp("clean_uaf.cpp", content);
  for (const auto& f : findings) {
    assert(f.rule_id != "AEGIS-CPP-001");
  }
  std::cout << "[PASS] test_use_after_free_not_flagged_when_reassigned" << std::endl;
}

void test_double_free_detected() {
  const std::string content =
      "void cleanup(int* p) {\n"
      "  free(p);\n"
      "  do_other_stuff();\n"
      "  free(p);\n"
      "}\n";

  const auto findings = aegis::analyze_cpp("dfree.cpp", content);

  bool found = false;
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-CPP-002") {
      found = true;
      assert(f.start_line == 4);
      assert(f.severity == aegis::FindingSeverity::High);
      assert(f.cwe == "CWE-415");
    }
  }
  assert(found);
  std::cout << "[PASS] test_double_free_detected" << std::endl;
}

void test_double_free_not_flagged_when_reassigned() {
  const std::string content =
      "void cleanup(int* p) {\n"
      "  free(p);\n"
      "  p = nullptr;\n"
      "  if (p) free(p);\n"
      "}\n";

  const auto findings = aegis::analyze_cpp("clean_dfree.cpp", content);
  for (const auto& f : findings) {
    assert(f.rule_id != "AEGIS-CPP-002");
  }
  std::cout << "[PASS] test_double_free_not_flagged_when_reassigned" << std::endl;
}

void test_off_by_one_buffer_overflow_detected() {
  // The exact real-world shape already present in this codebase's own
  // Layer 1 test fixture (test_security_scanner.cpp) — heap array of
  // size 5, loop condition uses <= 5.
  const std::string content =
      "int main() {\n"
      "    int* arr = new int[5];\n\n"
      "    for (int i = 0; i <= 5; i++) {\n"
      "        arr[i] = i;\n"
      "    }\n\n"
      "    delete[] arr;\n"
      "    return 0;\n"
      "}\n";

  const auto findings = aegis::analyze_cpp("offbyone.cpp", content);

  bool found = false;
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-CPP-003") {
      found = true;
      assert(f.file_path == "offbyone.cpp");
      assert(f.start_line == 5);  // arr[i] = i; line
      assert(f.severity == aegis::FindingSeverity::High);
      assert(f.cwe == "CWE-787");
    }
  }
  assert(found);
  std::cout << "[PASS] test_off_by_one_buffer_overflow_detected" << std::endl;
}

void test_correct_loop_bound_not_flagged() {
  // Clean fixture: same shape, but the loop condition correctly uses `<`
  // — must NOT be flagged.
  const std::string content =
      "int main() {\n"
      "    int* arr = new int[5];\n\n"
      "    for (int i = 0; i < 5; i++) {\n"
      "        arr[i] = i;\n"
      "    }\n\n"
      "    delete[] arr;\n"
      "    return 0;\n"
      "}\n";

  const auto findings = aegis::analyze_cpp("clean_loop.cpp", content);
  for (const auto& f : findings) {
    assert(f.rule_id != "AEGIS-CPP-003");
  }
  std::cout << "[PASS] test_correct_loop_bound_not_flagged" << std::endl;
}

void test_clean_file_produces_zero_findings() {
  const std::string content =
      "#include <iostream>\n"
      "int add(int a, int b) {\n"
      "  return a + b;\n"
      "}\n"
      "int main() {\n"
      "  std::cout << add(1, 2) << std::endl;\n"
      "  return 0;\n"
      "}\n";

  const auto findings = aegis::analyze_cpp("clean.cpp", content);
  assert(findings.empty());
  std::cout << "[PASS] test_clean_file_produces_zero_findings (cpp_analyzer)" << std::endl;
}

}  // namespace

void run_cpp_analyzer_tests() {
  test_use_after_free_detected();
  test_use_after_free_not_flagged_when_reassigned();
  test_double_free_detected();
  test_double_free_not_flagged_when_reassigned();
  test_off_by_one_buffer_overflow_detected();
  test_correct_loop_bound_not_flagged();
  test_clean_file_produces_zero_findings();
}
