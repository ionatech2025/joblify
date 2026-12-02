'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from './client';
import type { ApplicationStatus } from '@prisma/client';
import { withdrawApplication } from '@/app/actions/apply';
import { unwrap } from '@/lib/action-result';
import { applicationStatusLabel } from '@/lib/ui/status';

export type ApplicationListItem = {
  id: string;
  jobPostId: string;
  jobTitle: string;
  companyName: string;
  status: ApplicationStatus;
  appliedAt: string;
  matchScore: number | null;
};

// Drives the `/jobseeker/applications` page. Initial data ships from the
// server component, filtered by the same status; this hook handles client
// refetch and the optimistic withdraw below.

export function useApplications(
  userId: string,
  status: ApplicationStatus | null,
  initialData?: ApplicationListItem[],
) {
  return useQuery({
    queryKey: queryKeys.applicationsByStatus(userId, status),
    queryFn: async (): Promise<ApplicationListItem[]> => {
      const res = await fetch(
        status ? `/api/v1/applications?status=${status}` : '/api/v1/applications',
      );
      if (!res.ok)
        throw Object.assign(new Error('applications fetch failed'), { status: res.status });
      return res.json();
    },
    initialData,
    staleTime: 60_000,
  });
}

/** What the list and the application page both ask before a withdrawal. */
export function withdrawConfirmation(a: { jobTitle: string; status: ApplicationStatus }): string {
  return `Withdraw your application for ${a.jobTitle}? Its status is ${applicationStatusLabel(a.status)}. This can't be undone, and you can't apply to this job again.`;
}

export function useWithdrawApplication(userId: string) {
  const queryClient = useQueryClient();
  const lists = queryKeys.applications(userId);
  return useMutation({
    // unwrap so an expected failure ("already closed") rejects the mutation
    // with its real message — onError reads err.message, and a returned
    // { ok: false } would otherwise resolve as a success and roll nothing back.
    mutationFn: async ({ id, status }: Pick<ApplicationListItem, 'id' | 'status'>) =>
      unwrap(await withdrawApplication(id, status)),
    onMutate: async ({ id: applicationId }) => {
      await queryClient.cancelQueries({ queryKey: lists });
      const previous = queryClient.getQueriesData<ApplicationListItem[]>({ queryKey: lists });
      queryClient.setQueriesData<ApplicationListItem[]>({ queryKey: lists }, (rows) =>
        rows?.map((a) => (a.id === applicationId ? { ...a, status: 'WITHDRAWN' } : a)),
      );
      return { previous };
    },
    onError: (_err, _application, ctx) => {
      for (const [key, rows] of ctx?.previous ?? []) queryClient.setQueryData(key, rows);
    },
    onSettled: () => {
      // Deliberately not returned: returning the promise would hold the mutation
      // in "pending" until the refetch lands. Client-side, so nothing is
      // dropped on a response boundary.
      void queryClient.invalidateQueries({ queryKey: lists });
    },
  });
}
