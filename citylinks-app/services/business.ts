import { apiClient } from '../api/apiClient';

/** The business staff approved for this account, or null. Its name marks the services and offers that belong to it. */
export async function approvedBusiness(role: 'MANUAL_SERVICE_PROVIDER' | 'DIGITAL_SERVICE_PROVIDER'): Promise<{ name: string; category?: string } | null> {
  try {
    const { data } = await apiClient.get('/join-requests/my-status');
    const found = (data?.allRequests ?? []).find((r: any) => r.role === role && r.status === 'APPROVED');
    return found?.shopName ? { name: found.shopName, category: found.customService || found.serviceType || undefined } : null;
  } catch {
    return null;
  }
}

/** Rows under any of these names, newest first. Older app versions saved them under the person's name instead of the business. */
export async function rowsOf(path: string, nameParam: string, names: string[], params: object = {}): Promise<{ data: any[] }> {
  const different = [...new Map(names.map((name) => [name.trim().toLowerCase(), name])).values()];
  const answers = await Promise.all(different.map((name) => apiClient.get(path, { params: { ...params, [nameParam]: name } })));
  return { data: answers.flatMap((a) => a.data).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) };
}
