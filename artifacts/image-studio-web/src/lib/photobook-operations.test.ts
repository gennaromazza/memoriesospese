import { describe, expect, it, vi } from 'vitest';
import type { Photobook } from '@shared/photobook-types';
vi.mock('./queryClient', () => ({ queryClient: { invalidateQueries: vi.fn(async () => {}) } }));
import { booksForJob, refreshPhotobookOperations } from './photobook-operations';
import { queryClient } from './queryClient';

describe('shared Job and photobook readers', () => {
  it('includes direct, inferred and conflicting links, not unrelated standalone books', () => {
    const books = [
      { id: 'direct', jobId: 'job' }, { id: 'legacy', operationalJobId: 'job' },
      { id: 'conflict', associationJobIds: ['other', 'job'] }, { id: 'standalone' },
    ] as Photobook[];
    expect(booksForJob(books, 'job').map(b => b.id)).toEqual(['direct', 'legacy', 'conflict']);
    expect(booksForJob(books)).toBe(books);
  });
  it('refreshes both the global and Job shipment readers after an action', async () => {
    await refreshPhotobookOperations();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/photobooks'] });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/lab-shipments/job'] });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/lab-shipments'] });
  });
});
