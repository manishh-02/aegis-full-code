#include <cassert>
#include <iostream>

#include "aegis/lru_cache.hpp"

namespace {

void test_basic_get_put() {
  aegis::LruCache<std::string, int> cache(2);
  cache.put("a", 1);
  cache.put("b", 2);
  assert(cache.get("a").value() == 1);
  assert(cache.get("b").value() == 2);
  assert(!cache.get("c").has_value());
  std::cout << "[PASS] test_basic_get_put" << std::endl;
}

void test_eviction_order() {
  aegis::LruCache<std::string, int> cache(2);
  cache.put("a", 1);
  cache.put("b", 2);
  cache.put("c", 3);  // capacity 2 exceeded -> "a" (least recently used) evicted
  assert(!cache.get("a").has_value());
  assert(cache.get("b").value() == 2);
  assert(cache.get("c").value() == 3);
  std::cout << "[PASS] test_eviction_order" << std::endl;
}

void test_access_updates_recency() {
  aegis::LruCache<std::string, int> cache(2);
  cache.put("a", 1);
  cache.put("b", 2);
  cache.get("a");     // touching "a" makes it most-recently-used
  cache.put("c", 3);  // now "b" should be evicted instead of "a"
  assert(cache.get("a").value() == 1);
  assert(!cache.get("b").has_value());
  assert(cache.get("c").value() == 3);
  std::cout << "[PASS] test_access_updates_recency" << std::endl;
}

void test_overwrite_existing_key() {
  aegis::LruCache<std::string, int> cache(2);
  cache.put("a", 1);
  cache.put("a", 99);
  assert(cache.get("a").value() == 99);
  assert(cache.size() == 1);
  std::cout << "[PASS] test_overwrite_existing_key" << std::endl;
}

}  // namespace

void run_lru_cache_tests() {
  test_basic_get_put();
  test_eviction_order();
  test_access_updates_recency();
  test_overwrite_existing_key();
}
