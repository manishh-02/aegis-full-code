#include "aegis/aho_corasick.hpp"

#include <queue>

namespace aegis {

AhoCorasickAutomaton::AhoCorasickAutomaton(const std::vector<std::string>& patterns)
    : patterns_(patterns) {
  nodes_.emplace_back();  // root at index 0
  build_trie();
  build_failure_links();
}

void AhoCorasickAutomaton::build_trie() {
  for (size_t p = 0; p < patterns_.size(); ++p) {
    int current = 0;  // root
    for (unsigned char ch : patterns_[p]) {
      if (nodes_[current].children[ch] == -1) {
        nodes_.emplace_back();
        nodes_[current].children[ch] = static_cast<int>(nodes_.size()) - 1;
      }
      current = nodes_[current].children[ch];
    }
    nodes_[current].pattern_indices_ending_here.push_back(p);
  }
}

void AhoCorasickAutomaton::build_failure_links() {
  // Standard BFS construction of failure links, starting from the root's
  // direct children (whose failure link is always the root).
  std::queue<int> queue;
  for (int c = 0; c < 256; ++c) {
    int child = nodes_[0].children[c];
    if (child != -1) {
      nodes_[child].fail = 0;
      queue.push(child);
    } else {
      nodes_[0].children[c] = 0;  // root loops to itself on no-match, so the
                                   // main search loop never special-cases root.
    }
  }

  while (!queue.empty()) {
    int u = queue.front();
    queue.pop();
    for (int c = 0; c < 256; ++c) {
      int v = nodes_[u].children[c];
      if (v == -1) {
        // No explicit child: redirect through the failure link, exactly as
        // the parent's own transition on `c` resolves.
        nodes_[u].children[c] = nodes_[nodes_[u].fail].children[c];
        continue;
      }
      int fail_target = nodes_[u].fail;
      nodes_[v].fail = nodes_[fail_target].children[c];
      // Inherit "ends here" pattern indices through the failure link so a
      // shorter pattern that is a suffix of a longer one is still reported.
      for (size_t pat_idx : nodes_[nodes_[v].fail].pattern_indices_ending_here) {
        nodes_[v].pattern_indices_ending_here.push_back(pat_idx);
      }
      queue.push(v);
    }
  }
}

std::vector<AhoCorasickMatch> AhoCorasickAutomaton::search(const std::string& text) const {
  std::vector<AhoCorasickMatch> matches;
  int state = 0;
  for (size_t i = 0; i < text.size(); ++i) {
    unsigned char ch = static_cast<unsigned char>(text[i]);
    state = nodes_[state].children[ch];
    for (size_t pattern_idx : nodes_[state].pattern_indices_ending_here) {
      matches.push_back(AhoCorasickMatch{pattern_idx, i});
    }
  }
  return matches;
}

}  // namespace aegis
