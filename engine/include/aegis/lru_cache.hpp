#pragma once

#include <list>
#include <optional>
#include <string>
#include <unordered_map>

namespace aegis {

// Classic O(1) LRU cache: doubly-linked list (std::list, insertion-ordered)
// + hashmap from key -> list iterator. Used by the security/complexity
// scanners to memoize per-file-hash analysis results within a single
// AnalyzeRepository run (and could be extended to persist across runs) so
// re-scanning an unchanged file (by content hash) never re-runs the
// Aho-Corasick scan or complexity walk twice for identical content that
// appears in more than one place (e.g. vendored copies, monorepo dupes).
template <typename Key, typename Value>
class LruCache {
 public:
  explicit LruCache(size_t capacity) : capacity_(capacity) {}

  std::optional<Value> get(const Key& key) {
    auto it = index_.find(key);
    if (it == index_.end()) return std::nullopt;
    // Move accessed entry to the front (most-recently-used).
    items_.splice(items_.begin(), items_, it->second);
    return it->second->second;
  }

  void put(const Key& key, Value value) {
    auto it = index_.find(key);
    if (it != index_.end()) {
      it->second->second = std::move(value);
      items_.splice(items_.begin(), items_, it->second);
      return;
    }
    items_.emplace_front(key, std::move(value));
    index_[key] = items_.begin();
    if (items_.size() > capacity_) {
      auto last = std::prev(items_.end());
      index_.erase(last->first);
      items_.pop_back();
    }
  }

  size_t size() const { return items_.size(); }
  size_t capacity() const { return capacity_; }

 private:
  size_t capacity_;
  std::list<std::pair<Key, Value>> items_;
  std::unordered_map<Key, typename std::list<std::pair<Key, Value>>::iterator> index_;
};

}  // namespace aegis
