import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import type {
  Repository,
  Scan,
  Finding,
  SystemStatus,
  PullRequest,
} from '../types/domain';

export function useRepositories() {
  return useQuery({
    queryKey: ['repositories'],
    queryFn: async () => (await api.get<Repository[]>('/repositories')).data,
    refetchInterval: 30_000,
  });
}

export function useRepository(id: string | undefined) {
  return useQuery({
    queryKey: ['repository', id],
    queryFn: async () => (await api.get<Repository>(`/repositories/${id}`)).data,
    enabled: !!id,
  });
}

export function useGithubRepos() {
  return useQuery({
    queryKey: ['github-repos'],
    queryFn: async () => (await api.get<any[]>('/github/repos')).data,
    retry: false,
  });
}

export function useImportRepository() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: { githubRepoId: number; fullName: string }) =>
      (await api.post<Repository>('/repositories/import', payload)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['repositories'] }),
  });
}

export function useTriggerScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (repositoryId: string) =>
      (await api.post<Scan>(`/repositories/${repositoryId}/scans`)).data,
    onSuccess: (_data, repositoryId) => {
      qc.invalidateQueries({ queryKey: ['scans', repositoryId] });
      qc.invalidateQueries({ queryKey: ['scans'] });
    },
  });
}

export function useScans(repositoryId?: string) {
  return useQuery({
    queryKey: ['scans', repositoryId],
    queryFn: async () =>
      (
        await api.get<Scan[]>('/scans', {
          params: repositoryId ? { repositoryId } : undefined,
        })
      ).data,
    refetchInterval: 10_000,
  });
}

export function useScan(id: string | undefined) {
  return useQuery({
    queryKey: ['scan', id],
    queryFn: async () => (await api.get<Scan>(`/scans/${id}`)).data,
    enabled: !!id,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'running' || status === 'pending' ? 3_000 : false;
    },
  });
}

export function useFindings(params: { repositoryId?: string; scanId?: string; severity?: string }) {
  return useQuery({
    queryKey: ['findings', params],
    queryFn: async () => (await api.get<Finding[]>('/findings', { params })).data,
    refetchInterval: 15_000,
  });
}

export function useFinding(id: string | undefined) {
  return useQuery({
    queryKey: ['finding', id],
    queryFn: async () => (await api.get<Finding>(`/findings/${id}`)).data,
    enabled: !!id,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'ai_investigating' || status === 'validating' ? 4_000 : false;
    },
  });
}

export function useRequestRemediation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (findingId: string) =>
      (await api.post(`/findings/${findingId}/remediate`)).data,
    onSuccess: (_d, findingId) => qc.invalidateQueries({ queryKey: ['finding', findingId] }),
  });
}

export function usePullRequests(repositoryId?: string) {
  return useQuery({
    queryKey: ['pull-requests', repositoryId],
    queryFn: async () =>
      (
        await api.get<PullRequest[]>('/pull-requests', {
          params: repositoryId ? { repositoryId } : undefined,
        })
      ).data,
  });
}

export function useSystemStatus() {
  return useQuery({
    queryKey: ['system-status'],
    queryFn: async () => (await api.get<SystemStatus>('/system/status')).data,
    refetchInterval: 10_000,
  });
}
