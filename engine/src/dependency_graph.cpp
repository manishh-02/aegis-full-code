#include "aegis/dependency_graph.hpp"

#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>
#include <unordered_map>
#include <unordered_set>

namespace fs = std::filesystem;

namespace aegis {

namespace {

std::string read_file(const std::string& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream.is_open()) return {};
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

std::string to_forward_slash(std::string p) {
  for (auto& c : p) if (c == '\\') c = '/';
  return p;
}

// Resolves a relative specifier (e.g. "./util", "../lib/foo") against the
// directory of `from_file` into a repo-relative path, trying a small set of
// plausible file extensions/index files, and returns "" if nothing in
// `known_files` matches.
std::string resolve_relative_import(
    const std::string& from_file, const std::string& specifier,
    const std::unordered_set<std::string>& known_files) {
  if (specifier.empty() || specifier[0] != '.') return {};

  fs::path from_dir = fs::path(from_file).parent_path();
  fs::path resolved = (from_dir / specifier).lexically_normal();
  std::string base = to_forward_slash(resolved.generic_string());

  // TypeScript/NodeNext-style relative specifiers commonly carry an
  // explicit ".js" extension in source even though the file on disk is
  // actually ".ts" (the compiler rewrites .ts->.js at build time, but the
  // *source* import statement already says ".js" — e.g.
  // `import { config } from '../config/env.js'` importing env.ts). Strip
  // a known JS-family extension from the resolved base first so the
  // extension-candidate loop below can find the real source file.
  static const std::vector<std::string> stripable_suffixes = {".js", ".jsx", ".mjs", ".cjs"};
  std::string base_without_js_ext = base;
  for (const auto& suffix : stripable_suffixes) {
    if (base.size() > suffix.size() &&
        base.compare(base.size() - suffix.size(), suffix.size(), suffix) == 0) {
      base_without_js_ext = base.substr(0, base.size() - suffix.size());
      break;
    }
  }

  static const std::vector<std::string> candidates_suffixes = {
      "",       ".ts",        ".tsx",       ".js",        ".jsx",
      ".mjs",   ".cjs",       ".py",        ".h",         ".hpp",
      ".cpp",   ".cc",        "/index.ts",  "/index.tsx", "/index.js",
      "/index.mjs",
  };
  // Try the extension-stripped base first (covers the common .js->.ts
  // NodeNext case), then fall back to the literal specifier as written
  // (covers importing an actual .json/.css/non-source asset, or a
  // specifier with no extension at all).
  for (const auto& suffix : candidates_suffixes) {
    std::string candidate = base_without_js_ext + suffix;
    if (known_files.count(candidate) > 0) return candidate;
  }
  if (base_without_js_ext != base) {
    for (const auto& suffix : candidates_suffixes) {
      std::string candidate = base + suffix;
      if (known_files.count(candidate) > 0) return candidate;
    }
  }
  return {};
}

}  // namespace

DependencyGraph build_dependency_graph(const std::string& root_dir,
                                        const std::vector<SourceFile>& files) {
  DependencyGraph graph;

  std::unordered_set<std::string> known_files;
  known_files.reserve(files.size());
  for (const auto& f : files) known_files.insert(f.relative_path);

  // JS/TS: import ... from '...'; import('...'); require('...')
  static const std::regex js_import_re(
      R"((?:import\s+(?:[\w${},*\s]+\sfrom\s)?|require\s*\(\s*|import\s*\()\s*['"]([^'"]+)['"])");
  // Python: from X import ... / import X  (captures the module path token)
  static const std::regex py_import_re(
      R"(^\s*(?:from\s+(\.+[\w.]*)\s+import|import\s+(\.+[\w.]*)))");
  // C/C++: #include "local/header.h" (quoted local includes only)
  static const std::regex cpp_include_re(R"(#\s*include\s*\"([^\"]+)\")");

  for (const auto& file : files) {
    const std::string ext = file.extension;
    const bool is_js_ts = ext == ".ts" || ext == ".tsx" || ext == ".js" ||
                          ext == ".jsx" || ext == ".mjs" || ext == ".cjs";
    const bool is_py = ext == ".py";
    const bool is_cpp = ext == ".c" || ext == ".h" || ext == ".cc" ||
                        ext == ".cpp" || ext == ".hpp";
    if (!is_js_ts && !is_py && !is_cpp) continue;

    const std::string content = read_file(file.absolute_path);
    if (content.empty()) continue;

    std::unordered_set<std::string> targets_this_file;

    if (is_js_ts) {
      auto begin = std::sregex_iterator(content.begin(), content.end(), js_import_re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        std::string specifier = (*it)[1].str();
        std::string resolved =
            resolve_relative_import(file.relative_path, specifier, known_files);
        if (!resolved.empty()) targets_this_file.insert(resolved);
      }
    } else if (is_cpp) {
      auto begin = std::sregex_iterator(content.begin(), content.end(), cpp_include_re);
      auto end = std::sregex_iterator();
      for (auto it = begin; it != end; ++it) {
        std::string specifier = (*it)[1].str();
        // Quoted includes are typically relative to the including file's
        // directory already (not necessarily starting with "./").
        std::string with_dot = specifier.front() == '.' ? specifier : "./" + specifier;
        std::string resolved =
            resolve_relative_import(file.relative_path, with_dot, known_files);
        if (!resolved.empty()) targets_this_file.insert(resolved);
      }
    } else if (is_py) {
      std::istringstream lines(content);
      std::string line;
      while (std::getline(lines, line)) {
        std::smatch m;
        if (std::regex_search(line, m, py_import_re)) {
          std::string mod = m[1].matched ? m[1].str() : m[2].str();
          if (mod.empty() || mod[0] != '.') continue;
          std::string as_path = mod;
          for (auto& c : as_path) if (c == '.') c = '/';
          // Collapse the leading "//" produced by a leading "." -> "/"
          // back into "./" so resolve_relative_import treats it as relative.
          if (as_path.size() > 1 && as_path[0] == '/' && as_path[1] == '/') {
            as_path = "." + as_path.substr(1);
          } else if (!as_path.empty() && as_path[0] == '/') {
            as_path = "." + as_path;
          }
          std::string resolved =
              resolve_relative_import(file.relative_path, as_path, known_files);
          if (!resolved.empty()) targets_this_file.insert(resolved);
        }
      }
    }

    for (const auto& target : targets_this_file) {
      if (target == file.relative_path) continue;  // ignore self-loops
      graph.edges.push_back(DependencyEdge{file.relative_path, target});
      graph.adjacency[file.relative_path].push_back(target);
    }
  }

  return graph;
}

}  // namespace aegis
