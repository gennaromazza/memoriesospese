import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Photobook } from '@/lib/photobooks';

const mocks = vi.hoisted(() => ({
  books: [] as Photobook[],
  totalCount: 0,
  statusCounts: { active: 0, printQueue: 0, delivered: 0 },
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useInfiniteQuery: () => ({
      data: {
        pages: [{
          photobooks: mocks.books,
          totalCount: mocks.totalCount,
          statusCounts: mocks.statusCounts,
          nextCursor: 'next-page',
        }],
      },
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
      isLoading: false,
      isError: false,
    }),
    useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
      data: queryKey[0] === '/api/photobooks/requests' ? [] : [],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn(),
      isPending: false,
    }),
  };
});

vi.mock('wouter', () => ({ useLocation: () => ['/admin/photobooks', vi.fn()] }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/photobook/PhotobookTutorial', () => ({ default: () => null }));
vi.mock('@/components/photobook/MockupAdminFlow', () => ({
  MockupStatusLine: () => null,
}));
vi.mock('@/components/photobook/PhotobookMockupControls', () => ({ default: () => null }));
vi.mock('@/components/photobook/PhotobookShipmentOperations', () => ({ default: () => null }));
vi.mock('@/components/jobs/operativo/LabFileUploader', () => ({ default: () => null }));
vi.mock('@/components/jobs/operativo/LabSendFeedback', () => ({ default: () => null }));
vi.mock('./PhotobooksManager.css', () => ({}));

import PhotobooksManager from './PhotobooksManager';

function book(
  id: string,
  patch: Partial<Photobook> = {},
): Photobook {
  return {
    id,
    name: id,
    locked: false,
    archived: false,
    currentVersion: 1,
    versions: [{ version: 1, pageCount: 4 }],
    ...patch,
  } as Photobook;
}

describe('PhotobooksManager overview', () => {
  it('separates full status totals from the loaded page and keeps book groups intact', () => {
    mocks.books = [
      book('linked-book', { jobId: 'job-1', galleryId: 'gallery-1' }),
      book('standalone-book'),
      book('queued-book', { locked: true }),
      book('delivered-book', { archived: true }),
    ];
    mocks.totalCount = 24;
    mocks.statusCounts = { active: 12, printQueue: 7, delivered: 5 };

    const html = renderToStaticMarkup(<PhotobooksManager />);

    expect(html).toContain('Risultati caricati: 4 · Fotolibri totali: 24');
    expect(html).toMatch(/data-testid="photobook-status-active"><span>ALBUM ATTIVI<\/span><strong data-testid="photobook-status-count-active">12<\/strong><small>Caricati: 2<\/small>/);
    expect(html).toMatch(/data-testid="photobook-status-print-queue"><span>CODA DI STAMPA<\/span><strong data-testid="photobook-status-count-print-queue">07<\/strong><small>Caricati: 1<\/small>/);
    expect(html).toMatch(/data-testid="photobook-status-delivered"><span>CONSEGNATI<\/span><strong data-testid="photobook-status-count-delivered">05<\/strong><small>Caricati: 1<\/small>/);

    const linkedSection = html.match(/<section[^>]*data-testid="section-linked-photobooks"[\s\S]*?<\/section>/)?.[0] ?? '';
    const standaloneSection = html.match(/<section[^>]*data-testid="section-standalone-photobooks"[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(linkedSection).toContain('card-photobook-linked-book');
    expect(linkedSection).not.toContain('card-photobook-standalone-book');
    expect(standaloneSection).toContain('card-photobook-standalone-book');
    expect(standaloneSection).not.toContain('card-photobook-linked-book');
  });
});
