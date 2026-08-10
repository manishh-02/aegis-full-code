// Manual smoke-test CLI client for the AEGIS Analysis Engine gRPC server.
// Usage:
//   aegis_engine_test_client health [host:port]
//   aegis_engine_test_client analyze <repo_path> [host:port]
//
// This exists so the engine can be smoke-tested end-to-end WITHOUT needing
// the Node.js backend's grpc-js client to be wired up yet — a genuine,
// real gRPC round trip, not a mock.
#include <iostream>
#include <memory>
#include <string>

#include <grpcpp/grpcpp.h>

#include "analysis.grpc.pb.h"

namespace {

std::string category_name(aegis::engine::v1::FindingCategory c) {
  switch (c) {
    case aegis::engine::v1::FINDING_CATEGORY_SECURITY: return "security";
    case aegis::engine::v1::FINDING_CATEGORY_COMPLEXITY: return "complexity";
    case aegis::engine::v1::FINDING_CATEGORY_ARCHITECTURE: return "architecture";
    default: return "unspecified";
  }
}

std::string severity_name(aegis::engine::v1::FindingSeverity s) {
  switch (s) {
    case aegis::engine::v1::FINDING_SEVERITY_CRITICAL: return "critical";
    case aegis::engine::v1::FINDING_SEVERITY_HIGH: return "high";
    case aegis::engine::v1::FINDING_SEVERITY_MEDIUM: return "medium";
    case aegis::engine::v1::FINDING_SEVERITY_LOW: return "low";
    default: return "info";
  }
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    std::cerr << "Usage:\n  " << argv[0] << " health [host:port]\n  " << argv[0]
              << " analyze <repo_path> [host:port]" << std::endl;
    return 1;
  }

  const std::string command = argv[1];
  std::string target = "localhost:50051";

  auto channel = grpc::CreateChannel(target, grpc::InsecureChannelCredentials());
  auto stub = aegis::engine::v1::AnalysisEngine::NewStub(channel);

  if (command == "health") {
    if (argc >= 3) target = argv[2];
    channel = grpc::CreateChannel(target, grpc::InsecureChannelCredentials());
    stub = aegis::engine::v1::AnalysisEngine::NewStub(channel);

    aegis::engine::v1::HealthCheckRequest request;
    aegis::engine::v1::HealthCheckResponse response;
    grpc::ClientContext context;
    grpc::Status status = stub->HealthCheck(&context, request, &response);
    if (!status.ok()) {
      std::cerr << "HealthCheck RPC failed: " << status.error_message() << std::endl;
      return 1;
    }
    std::cout << "ok=" << response.ok() << " engine_version=" << response.engine_version()
              << " uptime_seconds=" << response.uptime_seconds() << std::endl;
    return 0;
  }

  if (command == "analyze") {
    if (argc < 3) {
      std::cerr << "analyze requires a repo_path argument" << std::endl;
      return 1;
    }
    const std::string repo_path = argv[2];
    if (argc >= 4) target = argv[3];
    channel = grpc::CreateChannel(target, grpc::InsecureChannelCredentials());
    stub = aegis::engine::v1::AnalysisEngine::NewStub(channel);

    aegis::engine::v1::AnalyzeRepositoryRequest request;
    request.set_scan_id("manual-test-scan");
    request.set_repository_id("manual-test-repo");
    request.set_repo_path(repo_path);

    aegis::engine::v1::AnalyzeRepositoryResponse response;
    grpc::ClientContext context;
    grpc::Status status = stub->AnalyzeRepository(&context, request, &response);
    if (!status.ok()) {
      std::cerr << "AnalyzeRepository RPC failed: " << status.error_message() << std::endl;
      return 1;
    }

    std::cout << "engine_version=" << response.engine_version() << std::endl;
    std::cout << "file_count=" << response.file_count() << std::endl;
    std::cout << "function_count=" << response.function_count() << std::endl;
    std::cout << "class_count=" << response.class_count() << std::endl;
    std::cout << "duration_ms=" << response.duration_ms() << std::endl;
    std::cout << "dependency_graph_edges=" << response.dependency_graph_size() << std::endl;
    std::cout << "call_graph_edges=" << response.call_graph_size() << std::endl;
    std::cout << "circular_dependencies=" << response.circular_dependencies_size() << std::endl;
    std::cout << "findings=" << response.findings_size() << std::endl;

    for (const auto& cycle : response.circular_dependencies()) {
      std::cout << "  CYCLE: ";
      for (const auto& f : cycle.files()) std::cout << f << " ";
      std::cout << std::endl;
    }

    for (const auto& finding : response.findings()) {
      std::cout << "  FINDING [" << category_name(finding.category()) << "/"
                << severity_name(finding.severity()) << "] " << finding.rule_id() << " "
                << finding.file_path() << ":" << finding.start_line() << " - "
                << finding.title() << std::endl;
    }

    return 0;
  }

  std::cerr << "Unknown command: " << command << std::endl;
  return 1;
}
