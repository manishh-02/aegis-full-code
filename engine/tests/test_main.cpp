// Test runner entrypoint — calls each test-suite function defined in the
// sibling test_*.cpp files. Kept as a plain assert-based runner (no
// external test framework) to match this phase's minimal-dependency scope;
// googletest is available via apt and could replace this later if the
// suite grows large enough to need fixtures/parameterization.
#include <iostream>

void run_tarjan_tests();
void run_aho_corasick_tests();
void run_lru_cache_tests();
void run_dependency_graph_tests();
void run_security_scanner_tests();

int main() {
  std::cout << "=== aegis_core_tests ===" << std::endl;
  run_tarjan_tests();
  run_aho_corasick_tests();
  run_lru_cache_tests();
  run_dependency_graph_tests();
  run_security_scanner_tests();
  std::cout << "=== ALL TESTS PASSED ===" << std::endl;
  return 0;
}
