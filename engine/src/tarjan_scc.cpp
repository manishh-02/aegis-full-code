#include "aegis/tarjan_scc.hpp"

#include <algorithm>
#include <stack>
#include <unordered_map>
#include <unordered_set>

namespace aegis {

namespace {

// Iterative Tarjan's SCC (explicit work-stack simulating recursion, to
// avoid a real recursive call stack blowing up on deep/large dependency
// graphs). Standard "index/lowlink/onstack" formulation; each simulated
// stack frame tracks which neighbor-iteration-index it's resuming at.
struct Frame {
  std::string node;
  size_t neighbor_index = 0;
};

}  // namespace

std::vector<std::vector<std::string>> find_circular_dependencies(
    const DependencyGraph& graph) {
  std::vector<std::vector<std::string>> result;

  // Collect every node that appears as either a source or a target, since
  // a node with only incoming edges still needs to be visited.
  std::unordered_set<std::string> all_nodes;
  for (const auto& edge : graph.edges) {
    all_nodes.insert(edge.from);
    all_nodes.insert(edge.to);
  }

  std::unordered_map<std::string, int> index;
  std::unordered_map<std::string, int> lowlink;
  std::unordered_map<std::string, bool> on_stack;
  std::vector<std::string> scc_stack;  // Tarjan's node stack
  int next_index = 0;

  auto neighbors_of = [&](const std::string& node) -> const std::vector<std::string>& {
    static const std::vector<std::string> empty;
    auto it = graph.adjacency.find(node);
    return it != graph.adjacency.end() ? it->second : empty;
  };

  for (const auto& start_node : all_nodes) {
    if (index.count(start_node) > 0) continue;  // already visited

    std::vector<Frame> work_stack;
    work_stack.push_back({start_node, 0});
    index[start_node] = next_index;
    lowlink[start_node] = next_index;
    ++next_index;
    scc_stack.push_back(start_node);
    on_stack[start_node] = true;

    while (!work_stack.empty()) {
      Frame& frame = work_stack.back();
      // NOTE: `v` is intentionally a *copy*, not a reference, of
      // frame.node. `frame` is a reference into `work_stack`'s backing
      // array; later in this loop body we call `work_stack.pop_back()`
      // (and, in the sibling branch below, `work_stack.push_back(...)`,
      // which can reallocate). Either mutation invalidates `frame` and
      // any reference bound to its members. `v` is read *after* the
      // pop_back() (e.g. `lowlink[v]`, `index[v]`) below, so it must own
      // its own storage rather than alias a Frame that may already be
      // destroyed/moved by then — otherwise this is a dangling-reference
      // read (undefined behavior; in practice it corrupted std::string's
      // internal length/capacity and crashed inside
      // basic_string::_M_create on some inputs).
      const std::string v = frame.node;
      const auto& neighbors = neighbors_of(v);

      if (frame.neighbor_index < neighbors.size()) {
        const std::string w = neighbors[frame.neighbor_index];
        ++frame.neighbor_index;

        if (index.count(w) == 0) {
          index[w] = next_index;
          lowlink[w] = next_index;
          ++next_index;
          scc_stack.push_back(w);
          on_stack[w] = true;
          work_stack.push_back({w, 0});
        } else if (on_stack[w]) {
          lowlink[v] = std::min(lowlink[v], index[w]);
        }
        // else: w visited and not on stack -> already in a closed SCC, ignore.
        continue;
      }

      // All neighbors of v processed: pop v's frame and propagate lowlink
      // to its parent (the frame now below it on the work stack).
      work_stack.pop_back();
      if (!work_stack.empty()) {
        const std::string& parent = work_stack.back().node;
        lowlink[parent] = std::min(lowlink[parent], lowlink[v]);
      }

      if (lowlink[v] == index[v]) {
        // v is a root of an SCC: pop the scc_stack down to (and including) v.
        std::vector<std::string> component;
        while (true) {
          std::string w = scc_stack.back();
          scc_stack.pop_back();
          on_stack[w] = false;
          component.push_back(w);
          if (w == v) break;
        }
        if (component.size() >= 2) {
          std::sort(component.begin(), component.end());
          result.push_back(std::move(component));
        }
        // A singleton component (size 1) is only a "cycle" if it has a
        // self-loop; dependency edges never self-loop here (see
        // dependency_graph.cpp — self-loops are explicitly skipped), so
        // singletons are always non-cycles and correctly excluded above.
      }
    }
  }

  return result;
}

}  // namespace aegis
