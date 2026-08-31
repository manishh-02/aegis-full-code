// Regression tests for the Python Layer 2 analyzer (src/python_analyzer.cpp):
// SQL injection, command injection, insecure deserialization, and path
// traversal. Each detector gets a vulnerable fixture and a clean fixture.
#include <cassert>
#include <iostream>
#include <string>

#include "aegis/python_analyzer.hpp"
#include "aegis/types.hpp"

namespace {

bool has_rule(const std::vector<aegis::Finding>& findings, const std::string& rule_id) {
  for (const auto& f : findings) {
    if (f.rule_id == rule_id) return true;
  }
  return false;
}

void test_sql_injection_via_fstring_detected() {
  const std::string content =
      "def get_user(user_id):\n"
      "    query = f\"SELECT * FROM users WHERE id = {user_id}\"\n"
      "    cursor.execute(f\"SELECT * FROM users WHERE id = {user_id}\")\n"
      "    return cursor.fetchone()\n";

  const auto findings = aegis::analyze_python("vuln.py", content);
  assert(has_rule(findings, "AEGIS-PY-001"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-PY-001") {
      assert(f.category == aegis::FindingCategory::Security);
      assert(f.cwe == "CWE-89");
      assert(f.start_line == 3);
    }
  }
  std::cout << "[PASS] test_sql_injection_via_fstring_detected" << std::endl;
}

void test_parameterized_query_not_flagged() {
  const std::string content =
      "def get_user(user_id):\n"
      "    cursor.execute(\"SELECT * FROM users WHERE id = %s\", (user_id,))\n"
      "    return cursor.fetchone()\n";

  const auto findings = aegis::analyze_python("clean_sql.py", content);
  assert(!has_rule(findings, "AEGIS-PY-001"));
  std::cout << "[PASS] test_parameterized_query_not_flagged" << std::endl;
}

void test_command_injection_via_os_system_detected() {
  const std::string content =
      "def run(filename):\n"
      "    os.system(\"cat \" + filename)\n";

  const auto findings = aegis::analyze_python("vuln_cmd.py", content);
  assert(has_rule(findings, "AEGIS-PY-002"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-PY-002") assert(f.cwe == "CWE-78");
  }
  std::cout << "[PASS] test_command_injection_via_os_system_detected" << std::endl;
}

void test_fixed_command_not_flagged() {
  const std::string content =
      "def run():\n"
      "    os.system(\"ls -la /tmp\")\n";

  const auto findings = aegis::analyze_python("clean_cmd.py", content);
  assert(!has_rule(findings, "AEGIS-PY-002"));
  std::cout << "[PASS] test_fixed_command_not_flagged" << std::endl;
}

void test_yaml_load_without_safe_loader_detected() {
  const std::string content =
      "def parse(data):\n"
      "    return yaml.load(data)\n";

  const auto findings = aegis::analyze_python("vuln_yaml.py", content);
  assert(has_rule(findings, "AEGIS-PY-003"));
  std::cout << "[PASS] test_yaml_load_without_safe_loader_detected" << std::endl;
}

void test_yaml_safe_load_not_flagged() {
  const std::string content =
      "def parse(data):\n"
      "    return yaml.load(data, Loader=yaml.SafeLoader)\n";

  const auto findings = aegis::analyze_python("clean_yaml.py", content);
  assert(!has_rule(findings, "AEGIS-PY-003"));
  std::cout << "[PASS] test_yaml_safe_load_not_flagged" << std::endl;
}

void test_pickle_loads_detected() {
  const std::string content =
      "def deserialize(data):\n"
      "    return pickle.loads(data)\n";

  const auto findings = aegis::analyze_python("vuln_pickle.py", content);
  assert(has_rule(findings, "AEGIS-PY-003"));
  std::cout << "[PASS] test_pickle_loads_detected" << std::endl;
}

void test_path_traversal_via_request_param_detected() {
  const std::string content =
      "def download(request):\n"
      "    filename = request.args.get('filename')\n"
      "    with open(filename) as f:\n"
      "        return f.read()\n";

  const auto findings = aegis::analyze_python("vuln_path.py", content);
  assert(has_rule(findings, "AEGIS-PY-004"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-PY-004") assert(f.cwe == "CWE-22");
  }
  std::cout << "[PASS] test_path_traversal_via_request_param_detected" << std::endl;
}

void test_open_with_literal_path_not_flagged() {
  const std::string content =
      "def load_config():\n"
      "    with open('/etc/app/config.yaml') as f:\n"
      "        return f.read()\n";

  const auto findings = aegis::analyze_python("clean_path.py", content);
  assert(!has_rule(findings, "AEGIS-PY-004"));
  std::cout << "[PASS] test_open_with_literal_path_not_flagged" << std::endl;
}

void test_clean_file_produces_zero_findings() {
  const std::string content =
      "def add(a, b):\n"
      "    return a + b\n\n"
      "def multiply(a, b):\n"
      "    return a * b\n";

  const auto findings = aegis::analyze_python("clean.py", content);
  assert(findings.empty());
  std::cout << "[PASS] test_clean_file_produces_zero_findings (python_analyzer)" << std::endl;
}

}  // namespace

void run_python_analyzer_tests() {
  test_sql_injection_via_fstring_detected();
  test_parameterized_query_not_flagged();
  test_command_injection_via_os_system_detected();
  test_fixed_command_not_flagged();
  test_yaml_load_without_safe_loader_detected();
  test_yaml_safe_load_not_flagged();
  test_pickle_loads_detected();
  test_path_traversal_via_request_param_detected();
  test_open_with_literal_path_not_flagged();
  test_clean_file_produces_zero_findings();
}
