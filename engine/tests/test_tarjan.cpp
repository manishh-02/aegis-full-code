// Minimal assert-based unit test for Tarjan's SCC (no external test
// framework dependency — kept lightweight per this phase's scope).
#include <cassert>
#include <iostream>

#include "aegis/tarjan_scc.hpp"

namespace {

void add_edge(aegis::DependencyGraph& graph, const std::string& from, const std::string& to) {
  graph.edges.push_back({from, to});
  graph.adjacency[from].push_back(to);
}

void test_simple_cycle() {
  aegis::DependencyGraph graph;
  add_edge(graph, "a.ts", "b.ts");
  add_edge(graph, "b.ts", "c.ts");
  add_edge(graph, "c.ts", "a.ts");  // closes the cycle a -> b -> c -> a

  const auto cycles = aegis::find_circular_dependencies(graph);
  assert(cycles.size() == 1);
  assert(cycles[0].size() == 3);
  std::cout << "[PASS] test_simple_cycle" << std::endl;
}

void test_no_cycle() {
  aegis::DependencyGraph graph;
  add_edge(graph, "a.ts", "b.ts");
  add_edge(graph, "b.ts", "c.ts");
  // a -> b -> c, no cycle.

  const auto cycles = aegis::find_circular_dependencies(graph);
  assert(cycles.empty());
  std::cout << "[PASS] test_no_cycle" << std::endl;
}

void test_two_independent_cycles() {
  aegis::DependencyGraph graph;
  add_edge(graph, "a.ts", "b.ts");
  add_edge(graph, "b.ts", "a.ts");
  add_edge(graph, "x.ts", "y.ts");
  add_edge(graph, "y.ts", "x.ts");
  add_edge(graph, "unrelated.ts", "a.ts");  // extra edge into a cycle, not itself cyclic

  const auto cycles = aegis::find_circular_dependencies(graph);
  assert(cycles.size() == 2);
  std::cout << "[PASS] test_two_independent_cycles" << std::endl;
}

void test_diamond_no_cycle() {
  // a -> b, a -> c, b -> d, c -> d : diamond shape, no cycle despite shared
  // descendant. Regression guard against false positives.
  aegis::DependencyGraph graph;
  add_edge(graph, "a.ts", "b.ts");
  add_edge(graph, "a.ts", "c.ts");
  add_edge(graph, "b.ts", "d.ts");
  add_edge(graph, "c.ts", "d.ts");

  const auto cycles = aegis::find_circular_dependencies(graph);
  assert(cycles.empty());
  std::cout << "[PASS] test_diamond_no_cycle" << std::endl;
}

}  // namespace

void run_tarjan_tests() {
  test_simple_cycle();
  test_no_cycle();
  test_two_independent_cycles();
  test_diamond_no_cycle();
}
