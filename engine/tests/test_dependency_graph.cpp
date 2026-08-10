#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>

#include "aegis/dependency_graph.hpp"
#include "aegis/repo_walker.hpp"

namespace fs = std::filesystem;

namespace {

void write_file(const fs::path& path, const std::string& content) {
  fs::create_directories(path.parent_path());
  std::ofstream out(path);
  out << content;
}

void test_ts_import_resolution_and_cycle_detection() {
  const fs::path root = fs::temp_directory_path() / "aegis_dep_graph_test";
  fs::remove_all(root);
  fs::create_directories(root);

  // a.ts imports b.ts, b.ts imports a.ts back -> circular.
  write_file(root / "a.ts", "import { fromB } from './b';\nexport const fromA = 1;\n");
  write_file(root / "b.ts", "import { fromA } from './a';\nexport const fromB = 2;\n");
  // c.ts imports a.ts but is not part of any cycle.
  write_file(root / "c.ts", "import { fromA } from './a';\n");

  const aegis::WalkResult walk = aegis::walk_repository_dfs(root.string());
  assert(walk.total_files == 3);

  const aegis::DependencyGraph graph = aegis::build_dependency_graph(root.string(), walk.files);
  assert(graph.edges.size() == 3);  // a->b, b->a, c->a

  bool has_a_to_b = false, has_b_to_a = false, has_c_to_a = false;
  for (const auto& edge : graph.edges) {
    if (edge.from == "a.ts" && edge.to == "b.ts") has_a_to_b = true;
    if (edge.from == "b.ts" && edge.to == "a.ts") has_b_to_a = true;
    if (edge.from == "c.ts" && edge.to == "a.ts") has_c_to_a = true;
  }
  assert(has_a_to_b && has_b_to_a && has_c_to_a);

  fs::remove_all(root);
  std::cout << "[PASS] test_ts_import_resolution_and_cycle_detection" << std::endl;
}

void test_ignores_bare_package_imports() {
  const fs::path root = fs::temp_directory_path() / "aegis_dep_graph_test2";
  fs::remove_all(root);
  fs::create_directories(root);

  write_file(root / "index.ts",
             "import express from 'express';\nimport { z } from 'zod';\n"
             "console.log('no local imports here');\n");

  const aegis::WalkResult walk = aegis::walk_repository_dfs(root.string());
  const aegis::DependencyGraph graph = aegis::build_dependency_graph(root.string(), walk.files);
  assert(graph.edges.empty());  // bare package specifiers must not resolve to edges

  fs::remove_all(root);
  std::cout << "[PASS] test_ignores_bare_package_imports" << std::endl;
}

}  // namespace

void run_dependency_graph_tests() {
  test_ts_import_resolution_and_cycle_detection();
  test_ignores_bare_package_imports();
}
