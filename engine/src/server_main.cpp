// AEGIS Analysis Engine — gRPC server entrypoint.
//
// Implements the `AnalysisEngine` service defined in proto/analysis.proto:
//   - HealthCheck: trivial liveness probe (used by the backend's
//     /api/system/status to report `engine: up|down` truthfully).
//   - AnalyzeRepository: runs the full static-analysis pipeline
//     (aegis::run_full_analysis) over a repository snapshot already
//     extracted to disk, and returns structured findings + graphs.
//
// Listens on 0.0.0.0:<port> where <port> comes from the AEGIS_ENGINE_PORT
// environment variable (default 50051, matching backend/.env.example's
// ENGINE_GRPC_PORT so both sides agree on the port without any hardcoded
// duplication).
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <string>

#include <grpcpp/grpcpp.h>

#include "analysis.grpc.pb.h"
#include "aegis/analysis_orchestrator.hpp"

namespace {

constexpr const char* kEngineVersion = "0.1.0-phase3";
const auto kProcessStartedAt = std::chrono::steady_clock::now();

aegis::engine::v1::FindingCategory to_proto_category(aegis::FindingCategory category) {
  switch (category) {
    case aegis::FindingCategory::Security:
      return aegis::engine::v1::FINDING_CATEGORY_SECURITY;
    case aegis::FindingCategory::Complexity:
      return aegis::engine::v1::FINDING_CATEGORY_COMPLEXITY;
    case aegis::FindingCategory::Architecture:
      return aegis::engine::v1::FINDING_CATEGORY_ARCHITECTURE;
    default:
      return aegis::engine::v1::FINDING_CATEGORY_UNSPECIFIED;
  }
}

aegis::engine::v1::FindingSeverity to_proto_severity(aegis::FindingSeverity severity) {
  switch (severity) {
    case aegis::FindingSeverity::Critical:
      return aegis::engine::v1::FINDING_SEVERITY_CRITICAL;
    case aegis::FindingSeverity::High:
      return aegis::engine::v1::FINDING_SEVERITY_HIGH;
    case aegis::FindingSeverity::Medium:
      return aegis::engine::v1::FINDING_SEVERITY_MEDIUM;
    case aegis::FindingSeverity::Low:
      return aegis::engine::v1::FINDING_SEVERITY_LOW;
    default:
      return aegis::engine::v1::FINDING_SEVERITY_INFO;
  }
}

class AnalysisEngineServiceImpl final : public aegis::engine::v1::AnalysisEngine::Service {
 public:
  grpc::Status HealthCheck(grpc::ServerContext* /*context*/,
                            const aegis::engine::v1::HealthCheckRequest* /*request*/,
                            aegis::engine::v1::HealthCheckResponse* response) override {
    response->set_ok(true);
    response->set_engine_version(kEngineVersion);
    const auto uptime = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::steady_clock::now() - kProcessStartedAt);
    response->set_uptime_seconds(uptime.count());
    return grpc::Status::OK;
  }

  grpc::Status AnalyzeRepository(
      grpc::ServerContext* /*context*/,
      const aegis::engine::v1::AnalyzeRepositoryRequest* request,
      aegis::engine::v1::AnalyzeRepositoryResponse* response) override {
    const std::string& repo_path = request->repo_path();

    std::cerr << "[aegis-engine] AnalyzeRepository scan_id=" << request->scan_id()
              << " repository_id=" << request->repository_id()
              << " repo_path=" << repo_path << std::endl;

    if (repo_path.empty()) {
      return grpc::Status(grpc::StatusCode::INVALID_ARGUMENT, "repo_path must not be empty");
    }

    aegis::AnalysisResult result;
    try {
      result = aegis::run_full_analysis(repo_path);
    } catch (const std::exception& ex) {
      std::cerr << "[aegis-engine] AnalyzeRepository EXCEPTION: " << ex.what() << std::endl;
      return grpc::Status(grpc::StatusCode::INTERNAL,
                           std::string("analysis failed: ") + ex.what());
    } catch (...) {
      std::cerr << "[aegis-engine] AnalyzeRepository UNKNOWN EXCEPTION" << std::endl;
      return grpc::Status(grpc::StatusCode::INTERNAL, "analysis failed: unknown exception");
    }

    response->set_engine_version(kEngineVersion);
    response->set_file_count(result.file_count);
    response->set_function_count(result.function_count);
    response->set_class_count(result.class_count);
    response->set_duration_ms(result.duration_ms);

    for (const auto& edge : result.dependency_graph.edges) {
      auto* proto_edge = response->add_dependency_graph();
      proto_edge->set_from(edge.from);
      proto_edge->set_to(edge.to);
    }

    for (const auto& edge : result.call_graph) {
      auto* proto_edge = response->add_call_graph();
      proto_edge->set_caller(edge.caller);
      proto_edge->set_callee(edge.callee);
    }

    for (const auto& cycle : result.circular_dependencies) {
      auto* proto_cycle = response->add_circular_dependencies();
      for (const auto& file : cycle) proto_cycle->add_files(file);
    }

    for (const auto& finding : result.findings) {
      auto* proto_finding = response->add_findings();
      proto_finding->set_rule_id(finding.rule_id);
      proto_finding->set_category(to_proto_category(finding.category));
      proto_finding->set_severity(to_proto_severity(finding.severity));
      proto_finding->set_title(finding.title);
      proto_finding->set_description(finding.description);
      proto_finding->set_file_path(finding.file_path);
      proto_finding->set_start_line(finding.start_line);
      proto_finding->set_end_line(finding.end_line);
      proto_finding->set_cwe(finding.cwe);
      proto_finding->set_confidence(finding.confidence);
      proto_finding->set_fingerprint(finding.fingerprint);
      proto_finding->set_snippet(finding.snippet);
    }

    std::cerr << "[aegis-engine] AnalyzeRepository completed in " << result.duration_ms
              << "ms: " << result.file_count << " files, " << result.findings.size()
              << " findings, " << result.circular_dependencies.size() << " cycles"
              << std::endl;

    return grpc::Status::OK;
  }
};

}  // namespace

int main() {
  const char* port_env = std::getenv("AEGIS_ENGINE_PORT");
  const std::string port = port_env && *port_env ? port_env : "50051";
  const std::string server_address = "0.0.0.0:" + port;

  AnalysisEngineServiceImpl service;

  grpc::ServerBuilder builder;
  builder.AddListeningPort(server_address, grpc::InsecureServerCredentials());
  builder.RegisterService(&service);

  std::unique_ptr<grpc::Server> server(builder.BuildAndStart());
  if (!server) {
    std::cerr << "[aegis-engine] FATAL: failed to start gRPC server on "
              << server_address << std::endl;
    return 1;
  }

  std::cerr << "[aegis-engine] AEGIS Analysis Engine v" << kEngineVersion
            << " listening on " << server_address << std::endl;
  server->Wait();
  return 0;
}
