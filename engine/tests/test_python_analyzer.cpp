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

// Regression test for a real-world gap found by testing against the
// genuinely-cloned manuelz120/extremely-vulnerable-flask-app repository
// (routes/signup.py): a SQLAlchemy session.execute(text(f"""..."""))
// call where the f-string interpolation lives on a *different physical
// line* than the `.execute(` call itself, inside a multi-line statement.
void test_sqlalchemy_multiline_fstring_sql_injection_detected() {
  const std::string content =
      "def validate_token(code, session):\n"
      "    result = session.execute(\n"
      "        text(f\"\"\"\n"
      "            SELECT id, code FROM t WHERE code = '{code}'\n"
      "        \"\"\")).first()\n"
      "    return result\n";

  const auto findings = aegis::analyze_python("vuln_sqlalchemy.py", content);
  assert(has_rule(findings, "AEGIS-PY-001"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-PY-001") {
      assert(f.cwe == "CWE-89");
      assert(f.start_line == 2);
    }
  }
  std::cout << "[PASS] test_sqlalchemy_multiline_fstring_sql_injection_detected" << std::endl;
}

void test_sqlalchemy_parameterized_multiline_not_flagged() {
  const std::string content =
      "def validate_token(code, session):\n"
      "    result = session.execute(\n"
      "        text(\"SELECT id, code FROM t WHERE code = :code\"),\n"
      "        {\"code\": code}).first()\n"
      "    return result\n";

  const auto findings = aegis::analyze_python("clean_sqlalchemy.py", content);
  assert(!has_rule(findings, "AEGIS-PY-001"));
  std::cout << "[PASS] test_sqlalchemy_parameterized_multiline_not_flagged" << std::endl;
}

// Regression test for a real false positive found via a genuine AI-generated
// remediation of manuelz120/extremely-vulnerable-flask-app's routes/signup.py
// (patch 3f9b8aa7-a7ee-4bbe-ab87-27b91b6da19e): the correct SQLAlchemy fix
// for the f-string-interpolated query keeps an f-string on the OUTER
// text(f"""...""") call (because it still legitimately interpolates the
// static, non-user-controlled RegistrationCode.__tablename__), while
// switching the actual attacker-controlled value from raw interpolation to
// a named bind placeholder (:code) plus a separate bound-parameters dict.
// Before this fix, the analyzer's plain f-string signal kept flagging this
// as unresolved forever, since the safe fix can never fully remove the
// f-string here — the fix must recognize the :placeholder + {dict} pair as
// the actual safety signal instead.
void test_sqlalchemy_fstring_table_name_with_bind_param_value_not_flagged() {
  const std::string content =
      "def validate_token(code, session):\n"
      "    result = session.execute(\n"
      "        text(f\"\"\"\n"
      "            SELECT id, code FROM {RegistrationCode.__tablename__} WHERE code = :code\n"
      "        \"\"\"), {\"code\": code}).first()\n"
      "    return result\n";

  const auto findings = aegis::analyze_python("clean_sqlalchemy_fstring_table.py", content);
  assert(!has_rule(findings, "AEGIS-PY-001"));
  std::cout << "[PASS] test_sqlalchemy_fstring_table_name_with_bind_param_value_not_flagged"
            << std::endl;
}

// Regression test for a real-world gap found by testing against the same
// repository's routes/account.py: `from pickle import dumps, loads` then
// a bare `loads(b64decode(preferences))` call with no `pickle.` prefix.
void test_bare_pickle_loads_import_detected() {
  const std::string content =
      "from pickle import dumps, loads\n"
      "from base64 import b64decode\n\n"
      "def get_preferences(preferences):\n"
      "    return loads(b64decode(preferences))\n";

  const auto findings = aegis::analyze_python("vuln_bare_pickle.py", content);
  assert(has_rule(findings, "AEGIS-PY-003"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-PY-003") {
      assert(f.cwe == "CWE-502");
      assert(f.start_line == 5);
    }
  }
  std::cout << "[PASS] test_bare_pickle_loads_import_detected" << std::endl;
}

// A bare `loads(...)` call is only insecure-deserialization when the
// name was actually imported from pickle. Importing `loads` from `json`
// (safe deserialization) must not be flagged.
void test_bare_json_loads_import_not_flagged() {
  const std::string content =
      "from json import loads\n\n"
      "def get_preferences(preferences):\n"
      "    return loads(preferences)\n";

  const auto findings = aegis::analyze_python("clean_bare_json.py", content);
  assert(!has_rule(findings, "AEGIS-PY-003"));
  std::cout << "[PASS] test_bare_json_loads_import_not_flagged" << std::endl;
}

// A function merely named `reloads` (contains "loads" as a substring but
// isn't the imported name itself) must not be flagged as a call to the
// bare-imported pickle loads().
void test_similarly_named_function_not_flagged() {
  const std::string content =
      "from pickle import loads\n\n"
      "def reloads(x):\n"
      "    return x * 2\n\n"
      "def compute(x):\n"
      "    return reloads(x)\n";

  const auto findings = aegis::analyze_python("clean_similar_name.py", content);
  assert(!has_rule(findings, "AEGIS-PY-003"));
  std::cout << "[PASS] test_similarly_named_function_not_flagged" << std::endl;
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
  test_sqlalchemy_multiline_fstring_sql_injection_detected();
  test_sqlalchemy_parameterized_multiline_not_flagged();
  test_sqlalchemy_fstring_table_name_with_bind_param_value_not_flagged();
  test_bare_pickle_loads_import_detected();
  test_bare_json_loads_import_not_flagged();
  test_similarly_named_function_not_flagged();
  test_path_traversal_via_request_param_detected();
  test_open_with_literal_path_not_flagged();
  test_clean_file_produces_zero_findings();
}
