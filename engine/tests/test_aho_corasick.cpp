#include <cassert>
#include <iostream>

#include "aegis/aho_corasick.hpp"

namespace {

void test_single_pattern_match() {
  aegis::AhoCorasickAutomaton automaton({"eval("});
  const auto matches = automaton.search("const x = eval(userInput);");
  assert(matches.size() == 1);
  assert(matches[0].pattern_index == 0);
  std::cout << "[PASS] test_single_pattern_match" << std::endl;
}

void test_multi_pattern_single_pass() {
  aegis::AhoCorasickAutomaton automaton({"AKIA", "eval(", "password"});
  // NOTE: matching is case-sensitive by design (see aho_corasick.hpp), so
  // the haystack must contain the exact literal "password" (lowercase) to
  // exercise that pattern — a prior version of this test used
  // "checkPassword()" (capital P), which can never match the lowercase
  // "password" pattern and silently made this assertion permanently
  // false. That went undetected because CMake's default Release build
  // defines NDEBUG, which strips assert() into a no-op (see CMakeLists.txt
  // fix forcing -UNDEBUG for the test binary) — this comment documents
  // both bugs so neither regresses silently again.
  const std::string haystack =
      "const key = 'AKIAABCDEFGH'; if (eval(x)) { checkpassword(); }";
  const auto matches = automaton.search(haystack);
  // Expect at least one match per pattern present in the haystack.
  bool found_akia = false, found_eval = false, found_password = false;
  for (const auto& m : matches) {
    if (m.pattern_index == 0) found_akia = true;
    if (m.pattern_index == 1) found_eval = true;
    if (m.pattern_index == 2) found_password = true;
  }
  assert(found_akia && found_eval && found_password);
  std::cout << "[PASS] test_multi_pattern_single_pass" << std::endl;
}

void test_no_match() {
  aegis::AhoCorasickAutomaton automaton({"AKIA", "eval("});
  const auto matches = automaton.search("const totally = 'clean code here';");
  assert(matches.empty());
  std::cout << "[PASS] test_no_match" << std::endl;
}

void test_overlapping_patterns() {
  // "he", "she", "hers" all appear in "ushers" - Aho-Corasick should find
  // all of them despite overlap (classic textbook example).
  aegis::AhoCorasickAutomaton automaton({"he", "she", "hers", "his"});
  const auto matches = automaton.search("ushers");
  assert(matches.size() >= 2);  // "she" and "he" both match within "ushers"
  std::cout << "[PASS] test_overlapping_patterns" << std::endl;
}

}  // namespace

void run_aho_corasick_tests() {
  test_single_pattern_match();
  test_multi_pattern_single_pass();
  test_no_match();
  test_overlapping_patterns();
}
