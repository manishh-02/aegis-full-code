cmake_minimum_required(VERSION 3.16)
project(aegis_engine CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

# ------------------------------------------------------------------------
# Dependencies: system-installed protobuf + grpc (apt: libprotobuf-dev,
# protobuf-compiler, libgrpc++-dev, protobuf-compiler-grpc). No vendored /
# fetched dependencies — this keeps the build reproducible in any container
# that has these apt packages installed (see docs/DECISIONS.md).
# ------------------------------------------------------------------------
find_package(Protobuf REQUIRED)
find_package(gRPC CONFIG REQUIRED)

message(STATUS "Using protobuf ${Protobuf_VERSION}")
message(STATUS "Using gRPC ${gRPC_VERSION}")

# ------------------------------------------------------------------------
# Generate C++ sources from proto/analysis.proto (protobuf messages +
# gRPC service stubs) into the build tree.
# ------------------------------------------------------------------------
set(PROTO_FILE ${CMAKE_SOURCE_DIR}/proto/analysis.proto)
set(GENERATED_DIR ${CMAKE_BINARY_DIR}/generated)
file(MAKE_DIRECTORY ${GENERATED_DIR})

set(PROTO_SRCS ${GENERATED_DIR}/analysis.pb.cc)
set(PROTO_HDRS ${GENERATED_DIR}/analysis.pb.h)
set(GRPC_SRCS ${GENERATED_DIR}/analysis.grpc.pb.cc)
set(GRPC_HDRS ${GENERATED_DIR}/analysis.grpc.pb.h)

find_program(GRPC_CPP_PLUGIN grpc_cpp_plugin REQUIRED)

add_custom_command(
  OUTPUT ${PROTO_SRCS} ${PROTO_HDRS} ${GRPC_SRCS} ${GRPC_HDRS}
  COMMAND protobuf::protoc
  ARGS
    --cpp_out=${GENERATED_DIR}
    --grpc_out=${GENERATED_DIR}
    --plugin=protoc-gen-grpc=${GRPC_CPP_PLUGIN}
    -I ${CMAKE_SOURCE_DIR}/proto
    ${PROTO_FILE}
  DEPENDS ${PROTO_FILE}
  COMMENT "Generating protobuf/gRPC C++ sources from analysis.proto"
)

add_custom_target(generated_proto DEPENDS ${PROTO_SRCS} ${PROTO_HDRS} ${GRPC_SRCS} ${GRPC_HDRS})

# ------------------------------------------------------------------------
# Core analysis library — real DSA implementations, no external deps
# beyond the C++ standard library. Kept separate from the gRPC server
# entrypoint so it can be unit-tested in isolation (see tests/).
# ------------------------------------------------------------------------
add_library(aegis_core STATIC
  src/hashing.cpp
  src/function_spans.cpp
  src/repo_walker.cpp
  src/dependency_graph.cpp
  src/tarjan_scc.cpp
  src/aho_corasick.cpp
  src/security_scanner.cpp
  src/complexity_scanner.cpp
  src/call_graph.cpp
  src/cpp_analyzer.cpp
  src/python_analyzer.cpp
  src/javascript_analyzer.cpp
  src/language_analyzer.cpp
  src/analysis_orchestrator.cpp
)
target_include_directories(aegis_core PUBLIC ${CMAKE_SOURCE_DIR}/include)

# ------------------------------------------------------------------------
# gRPC server binary
# ------------------------------------------------------------------------
add_executable(aegis_engine_server
  src/server_main.cpp
  ${PROTO_SRCS}
  ${GRPC_SRCS}
)
add_dependencies(aegis_engine_server generated_proto)
target_include_directories(aegis_engine_server PRIVATE ${GENERATED_DIR} ${CMAKE_SOURCE_DIR}/include)
target_link_libraries(aegis_engine_server
  PRIVATE
    aegis_core
    gRPC::grpc++
    protobuf::libprotobuf
)

# ------------------------------------------------------------------------
# Standalone CLI test client — used for manual smoke-testing without
# needing a Node.js grpc-js client (see tests/manual_client_main.cpp).
# ------------------------------------------------------------------------
add_executable(aegis_engine_test_client
  tests/manual_client_main.cpp
  ${PROTO_SRCS}
  ${GRPC_SRCS}
)
add_dependencies(aegis_engine_test_client generated_proto)
target_include_directories(aegis_engine_test_client PRIVATE ${GENERATED_DIR} ${CMAKE_SOURCE_DIR}/include)
target_link_libraries(aegis_engine_test_client
  PRIVATE
    gRPC::grpc++
    protobuf::libprotobuf
)

# ------------------------------------------------------------------------
# Unit tests for the core DSA (no gRPC dependency) — plain assert-based
# executable, no external test framework needed (googletest is available
# via apt as a possible future upgrade, kept minimal for now).
# ------------------------------------------------------------------------
add_executable(aegis_core_tests
  tests/test_main.cpp
  tests/test_tarjan.cpp
  tests/test_aho_corasick.cpp
  tests/test_lru_cache.cpp
  tests/test_dependency_graph.cpp
  tests/test_security_scanner.cpp
  tests/test_cpp_analyzer.cpp
  tests/test_python_analyzer.cpp
  tests/test_javascript_analyzer.cpp
)
target_link_libraries(aegis_core_tests PRIVATE aegis_core)

# CRITICAL: the default CMAKE_BUILD_TYPE=Release (set above) implies
# -DNDEBUG, which makes every assert() in these test files a silent no-op
# — the test binary would run to completion and report success even if
# every single assertion actually failed. This was discovered and fixed
# during the multi-language upgrade: assert()-based tests had been
# silently non-functional (the Docker build's "hard test gate" comment in
# engine/Dockerfile was not actually gating on anything). -UNDEBUG here
# re-enables real assert() checking for the test binary specifically,
# without affecting the Release optimization flags (-O3) or NDEBUG status
# of aegis_core/aegis_engine_server themselves.
target_compile_options(aegis_core_tests PRIVATE -UNDEBUG)

enable_testing()
add_test(NAME aegis_core_tests COMMAND aegis_core_tests)
