import { describe, expect, it } from 'vitest';
import { resolvePhotobookLinks } from './photobook-operational-links.js';

describe('read-only operational links', () => {
  it('resolves a gallery-only legacy association and a reverse shipment link without mutation', () => {
    const book = { id: 'b', galleryId: 'g' };
    expect(resolvePhotobookLinks(book, { jobId: 'job' }, [{ id: 's', photobookId: 'b', jobId: 'job' }])).toMatchObject({
      operationalJobId: 'job', operationalShipmentId: 's', associatedShipmentIds: ['s'], associationWarnings: [],
    });
    expect(book).toEqual({ id: 'b', galleryId: 'g' });
  });
  it('keeps standalone books independent and never matches a generic shipment by name', () => {
    expect(resolvePhotobookLinks({ id: 'b', name: 'Album' }, null, [{ id: 'generic', descrizione: 'Album', jobId: 'job' }]))
      .toMatchObject({ operationalJobId: null, associatedShipmentIds: [], operationalShipmentId: null });
  });
  it('reports conflicting jobs and missing or multiple shipments instead of guessing', () => {
    const conflict = resolvePhotobookLinks({ id: 'b', jobId: 'a', labShipmentId: 'missing' }, { jobId: 'b' }, []);
    expect(conflict.operationalJobId).toBeNull();
    expect(conflict.associationWarnings).toHaveLength(2);
    const multiple = resolvePhotobookLinks({ id: 'b' }, null, [{ id: 's1', photobookId: 'b' }, { id: 's2', photobookId: 'b' }]);
    expect(multiple.operationalShipmentId).toBeNull();
    expect(multiple.associationWarnings).toHaveLength(1);
  });
  it('accepts only an override confirmed against the exact current gallery association', () => {
    const book = { id: 'b', jobId: 'job', galleryId: 'g', associationOverride: { jobId: 'job', galleryId: 'g', galleryJobId: 'old' } };
    expect(resolvePhotobookLinks(book, { jobId: 'old' }, []).associationWarnings).toEqual([]);
    expect(resolvePhotobookLinks(book, { jobId: 'changed' }, []).operationalJobId).toBeNull();
  });
  it('blocks a linked shipment owned by another book', () => {
    expect(resolvePhotobookLinks({ id: 'b', labShipmentId: 's' }, null, [{ id: 's', photobookId: 'other' }]).operationalShipmentId).toBeNull();
  });
});
