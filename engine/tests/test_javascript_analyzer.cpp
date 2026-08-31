// Regression tests for the JavaScript/TypeScript Layer 2 analyzer
// (src/javascript_analyzer.cpp): SQL injection, path traversal, insecure
// deserialization, prototype pollution. Each detector gets a vulnerable
// fixture and a clean fixture.
#include <cassert>
#include <iostream>
#include <string>

#include "aegis/javascript_analyzer.hpp"
#include "aegis/types.hpp"

namespace {

bool has_rule(const std::vector<aegis::Finding>& findings, const std::string& rule_id) {
  for (const auto& f : findings) {
    if (f.rule_id == rule_id) return true;
  }
  return false;
}

void test_sql_injection_via_template_literal_detected() {
  const std::string content =
      "function getUser(userId) {\n"
      "  return db.query(`SELECT * FROM users WHERE id = ${userId}`);\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("vuln.js", content);
  assert(has_rule(findings, "AEGIS-JS-001"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-JS-001") {
      assert(f.category == aegis::FindingCategory::Security);
      assert(f.cwe == "CWE-89");
      assert(f.start_line == 2);
    }
  }
  std::cout << "[PASS] test_sql_injection_via_template_literal_detected" << std::endl;
}

void test_parameterized_query_not_flagged() {
  const std::string content =
      "function getUser(userId) {\n"
      "  return db.query('SELECT * FROM users WHERE id = ?', [userId]);\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("clean_sql.js", content);
  assert(!has_rule(findings, "AEGIS-JS-001"));
  std::cout << "[PASS] test_parameterized_query_not_flagged (js)" << std::endl;
}

void test_path_traversal_via_req_params_detected() {
  const std::string content =
      "app.get('/download', (req, res) => {\n"
      "  fs.readFile(req.params.filename, (err, data) => res.send(data));\n"
      "});\n";

  const auto findings = aegis::analyze_javascript("vuln_path.js", content);
  assert(has_rule(findings, "AEGIS-JS-002"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-JS-002") assert(f.cwe == "CWE-22");
  }
  std::cout << "[PASS] test_path_traversal_via_req_params_detected" << std::endl;
}

void test_fs_with_literal_path_not_flagged() {
  const std::string content =
      "function loadConfig() {\n"
      "  fs.readFile('/etc/app/config.json', (err, data) => {});\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("clean_path.js", content);
  assert(!has_rule(findings, "AEGIS-JS-002"));
  std::cout << "[PASS] test_fs_with_literal_path_not_flagged" << std::endl;
}

void test_unserialize_detected() {
  const std::string content =
      "const y = require('node-serialize');\n"
      "function restore(data) {\n"
      "  return y.unserialize(data);\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("vuln_deser.js", content);
  assert(has_rule(findings, "AEGIS-JS-003"));
  std::cout << "[PASS] test_unserialize_detected" << std::endl;
}

void test_json_parse_not_flagged() {
  const std::string content =
      "function restore(data) {\n"
      "  return JSON.parse(data);\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("clean_deser.js", content);
  assert(!has_rule(findings, "AEGIS-JS-003"));
  std::cout << "[PASS] test_json_parse_not_flagged" << std::endl;
}

void test_prototype_pollution_via_merge_detected() {
  const std::string content =
      "app.post('/settings', (req, res) => {\n"
      "  const settings = Object.assign({}, req.body);\n"
      "  res.send(settings);\n"
      "});\n";

  const auto findings = aegis::analyze_javascript("vuln_proto.js", content);
  assert(has_rule(findings, "AEGIS-JS-004"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-JS-004") assert(f.cwe == "CWE-1321");
  }
  std::cout << "[PASS] test_prototype_pollution_via_merge_detected" << std::endl;
}

void test_merge_of_fixed_object_not_flagged() {
  const std::string content =
      "function build() {\n"
      "  const settings = Object.assign({}, defaults, overrides);\n"
      "  return settings;\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("clean_proto.js", content);
  assert(!has_rule(findings, "AEGIS-JS-004"));
  std::cout << "[PASS] test_merge_of_fixed_object_not_flagged" << std::endl;
}

// Regression test for a real-world gap found by testing against the
// genuinely-present OWASP/NodeGoat repository (app/data/
// allocations-dao.js): a MongoDB $where clause built with template-
// literal interpolation of a user-controlled 'threshold' query param —
// NodeGoat's intentional "A1-2 NoSQL Injection" training vulnerability.
void test_nosql_injection_via_where_detected() {
  const std::string content =
      "function getByUserIdAndThreshold(userId, threshold) {\n"
      "  return {\n"
      "    $where: `this.userId == ${userId} && this.stocks > '${threshold}'`\n"
      "  };\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("vuln_nosql.js", content);
  assert(has_rule(findings, "AEGIS-JS-005"));
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-JS-005") {
      assert(f.cwe == "CWE-943");
      assert(f.start_line == 3);
    }
  }
  std::cout << "[PASS] test_nosql_injection_via_where_detected" << std::endl;
}

void test_where_with_literal_value_not_flagged() {
  const std::string content =
      "function getActiveUsers() {\n"
      "  return { $where: 'this.active == true' };\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("clean_nosql.js", content);
  assert(!has_rule(findings, "AEGIS-JS-005"));
  std::cout << "[PASS] test_where_with_literal_value_not_flagged" << std::endl;
}

// Regression test for a false positive found while re-verifying the
// AEGIS-JS-005 fix against the real OWASP/NodeGoat repository:
// app/data/allocations-dao.js has an entire commented-out $where example
// wrapped in a /* ... */ block comment (dead code demonstrating the fix),
// with no per-line '//' or '*' prefix recognized by the old comment-skip
// logic. Must not be flagged.
void test_where_inside_block_comment_not_flagged() {
  const std::string content =
      "function getByUserIdAndThreshold(userId, threshold) {\n"
      "  if (threshold) {\n"
      "    /*\n"
      "    // Fix for A1 - 2 NoSQL Injection - escape properly\n"
      "    const parsedThreshold = parseInt(threshold, 10);\n"
      "    if (parsedThreshold >= 0 && parsedThreshold <= 99) {\n"
      "      return {$where: `this.userId == ${userId} && this.stocks > ${parsedThreshold}`};\n"
      "    }\n"
      "    */\n"
      "    return { $where: `this.userId == ${userId} && this.stocks > '${threshold}'` };\n"
      "  }\n"
      "}\n";

  const auto findings = aegis::analyze_javascript("mixed_comment.js", content);
  int js005_count = 0;
  for (const auto& f : findings) {
    if (f.rule_id == "AEGIS-JS-005") {
      ++js005_count;
      // Only the live (uncommented) $where on line 10 should be flagged,
      // not the one at line 7 inside the block comment.
      assert(f.start_line == 10);
    }
  }
  assert(js005_count == 1);
  std::cout << "[PASS] test_where_inside_block_comment_not_flagged" << std::endl;
}

void test_clean_file_produces_zero_findings() {
  const std::string content =
      "function add(a, b) {\n"
      "  return a + b;\n"
      "}\n"
      "module.exports = { add };\n";

  const auto findings = aegis::analyze_javascript("clean.js", content);
  assert(findings.empty());
  std::cout << "[PASS] test_clean_file_produces_zero_findings (javascript_analyzer)" << std::endl;
}

}  // namespace

void run_javascript_analyzer_tests() {
  test_sql_injection_via_template_literal_detected();
  test_parameterized_query_not_flagged();
  test_path_traversal_via_req_params_detected();
  test_fs_with_literal_path_not_flagged();
  test_unserialize_detected();
  test_json_parse_not_flagged();
  test_prototype_pollution_via_merge_detected();
  test_merge_of_fixed_object_not_flagged();
  test_nosql_injection_via_where_detected();
  test_where_with_literal_value_not_flagged();
  test_where_inside_block_comment_not_flagged();
  test_clean_file_produces_zero_findings();
}
