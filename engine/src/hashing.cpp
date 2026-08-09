#include "aegis/hashing.hpp"

#include <cstdint>
#include <iomanip>
#include <sstream>

namespace aegis {

uint64_t fnv1a_hash(const std::string& data) {
  constexpr uint64_t kOffsetBasis = 14695981039346656037ULL;
  constexpr uint64_t kPrime = 1099511628211ULL;
  uint64_t hash = kOffsetBasis;
  for (unsigned char c : data) {
    hash ^= static_cast<uint64_t>(c);
    hash *= kPrime;
  }
  return hash;
}

std::string fnv1a_hash_hex(const std::string& data) {
  std::ostringstream oss;
  oss << std::hex << std::setw(16) << std::setfill('0') << fnv1a_hash(data);
  return oss.str();
}

}  // namespace aegis
