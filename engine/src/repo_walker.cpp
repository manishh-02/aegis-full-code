#include "aegis/repo_walker.hpp"

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <stack>
#include <unordered_set>

namespace fs = std::filesystem;

namespace aegis {

namespace {

const std::unordered_set<std::string>& directory_ignore_list() {
  static const std::unordered_set<std::string> ignored = {
      ".git",      "node_modules", "dist",        "build",     ".next",
      ".nuxt",     "coverage",     "vendor",      "target",    ".venv",
      "venv",      "__pycache__",  ".turbo",      ".cache",    ".wrangler",
      "generated", "cmake-build-debug", "cmake-build-release",
  };
  return ignored;
}

const std::unordered_set<std::string>& text_extensions() {
  static const std::unordered_set<std::string> exts = {
      ".ts",  ".tsx", ".js",  ".jsx",  ".mjs", ".cjs", ".py",  ".rb",
      ".go",  ".rs",  ".java", ".kt",  ".c",   ".h",   ".cc",  ".cpp",
      ".hpp", ".cs",  ".php", ".swift", ".m",  ".scala", ".sh", ".bash",
      ".json", ".yml", ".yaml", ".toml", ".md", ".mdx", ".sql", ".html",
      ".css", ".scss", ".less", ".vue", ".svelte", ".proto",
  };
  return exts;
}

constexpr uint64_t kMaxFileBytesForLineCount = 2ULL * 1024 * 1024;  // 2MB

uint32_t count_lines(const fs::path& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream.is_open()) return 0;
  uint32_t lines = 0;
  char ch;
  bool saw_any = false;
  while (stream.get(ch)) {
    saw_any = true;
    if (ch == '\n') ++lines;
  }
  // Count a trailing partial line (no final newline) as a line too.
  if (saw_any) ++lines;
  return lines;
}

std::string to_forward_slash(const std::string& p) {
  std::string out = p;
  std::replace(out.begin(), out.end(), '\\', '/');
  return out;
}

}  // namespace

WalkResult walk_repository_dfs(const std::string& root_dir) {
  WalkResult result;
  const fs::path root(root_dir);
  if (!fs::exists(root) || !fs::is_directory(root)) {
    return result;
  }

  // Explicit iterative stack-based DFS over the directory tree.
  std::stack<fs::path> stack;
  stack.push(root);

  while (!stack.empty()) {
    fs::path current = stack.top();
    stack.pop();

    std::error_code ec;
    for (const auto& entry : fs::directory_iterator(
             current, fs::directory_options::skip_permission_denied, ec)) {
      if (ec) continue;
      const auto& path = entry.path();
      const std::string name = path.filename().string();

      if (entry.is_directory(ec)) {
        if (ec) continue;
        if (directory_ignore_list().count(name) > 0) continue;
        if (!name.empty() && name[0] == '.' && name != ".") {
          // Skip dotfolders generally (.git already covered explicitly,
          // but this also skips .idea, .vscode, .github, etc. from stats —
          // .github is intentionally excluded from *line-count* stats but
          // is still relevant to the caller for workflow inspection later).
          if (name != ".github") continue;
        }
        stack.push(path);
        continue;
      }

      if (!entry.is_regular_file(ec) || ec) continue;

      SourceFile file;
      file.absolute_path = path.string();
      file.relative_path = to_forward_slash(
          fs::relative(path, root, ec).string());
      if (ec) file.relative_path = to_forward_slash(path.string());
      file.extension = path.extension().string();
      std::transform(file.extension.begin(), file.extension.end(),
                      file.extension.begin(), ::tolower);

      std::error_code size_ec;
      file.size_bytes = fs::file_size(path, size_ec);
      if (size_ec) file.size_bytes = 0;

      if (text_extensions().count(file.extension) > 0 &&
          file.size_bytes <= kMaxFileBytesForLineCount) {
        file.line_count = count_lines(path);
        result.total_lines += file.line_count;
      }

      result.files.push_back(std::move(file));
      ++result.total_files;
    }
  }

  return result;
}

}  // namespace aegis
