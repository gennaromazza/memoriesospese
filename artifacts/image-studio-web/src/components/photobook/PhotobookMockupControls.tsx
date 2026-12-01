import { useState } from 'react';
import { Button } from '@/components/ui/button';
import PhotobookMockup from '@/components/photobook/PhotobookMockup';

/** Lazy mount: a collapsed album must not load a renderer or its assets. */
export default function PhotobookMockupControls({ photobookId, version, readOnly }: {
  photobookId: string; version: number; readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <section className="space-y-2 text-sm">
    <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Chiudi mockup' : 'Gestisci mockup facoltativo'}
    </Button>
    {open && <PhotobookMockup photobookId={photobookId} version={version} readOnly={readOnly} summary />}
  </section>;
}
