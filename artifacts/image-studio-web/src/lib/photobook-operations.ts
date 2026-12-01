import type { Photobook } from '@shared/photobook-types';
import { queryClient } from './queryClient';

export function booksForJob(books: Photobook[], jobId?: string) {
  return jobId ? books.filter(book =>
    book.jobId === jobId || book.operationalJobId === jobId || book.associationJobIds?.includes(jobId),
  ) : books;
}

/** All readers share one invalidation boundary, including generic shipment cards. */
export function refreshPhotobookOperations() {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['/api/photobooks'] }),
    queryClient.invalidateQueries({ queryKey: ['/api/lab-shipments'] }),
    queryClient.invalidateQueries({ queryKey: ['/api/lab-shipments/job'] }),
    queryClient.invalidateQueries({ queryKey: ['recent-lab-shipments'] }),
  ]);
}
