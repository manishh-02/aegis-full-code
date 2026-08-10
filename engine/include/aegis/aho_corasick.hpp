#pragma once

#include <array>
#include <memory>
#include <string>
#include <vector>

namespace aegis {

// A single match produced by the Aho-Corasick automaton: which pattern
// matched, and the (0-based, inclusive) end offset in the haystack where
// the match finished (start offset = end - pattern.length() + 1).
struct AhoCorasickMatch {
  size_t pattern_index = 0;
  size_t end_offset = 0;
};

// Classic Aho-Corasick multi-pattern string-matching automaton, built on
// top of a Trie of the pattern set with computed failure links (the
// standard BFS failure-function construction), giving O(n + m + z) total
// matching time across n patterns / m haystack length / z matches — used
// here to scan every source file for dozens of secret/vulnerability
// patterns (AWS keys, private key headers, eval(), etc.) in a SINGLE pass
// per file instead of running each pattern as its own regex scan.
class AhoCorasickAutomaton {
 public:
  // Builds the automaton (Trie + failure links) from a fixed pattern set.
  // Patterns are matched case-sensitively as literal substrings.
  explicit AhoCorasickAutomaton(const std::vector<std::string>& patterns);

  // Scans `text` and returns every match found (patterns may overlap).
  std::vector<AhoCorasickMatch> search(const std::string& text) const;

 private:
  struct Node {
    // Children keyed by byte value (0-255) — a fixed-size array trie,
    // chosen over a hashmap-per-node for cache-friendlier traversal given
    // the pattern alphabet here is bytes, not full Unicode codepoints.
    std::array<int, 256> children;
    int fail = 0;
    std::vector<size_t> pattern_indices_ending_here;

    Node() { children.fill(-1); }
  };

  std::vector<Node> nodes_;
  std::vector<std::string> patterns_;

  void build_trie();
  void build_failure_links();
};

}  // namespace aegis
