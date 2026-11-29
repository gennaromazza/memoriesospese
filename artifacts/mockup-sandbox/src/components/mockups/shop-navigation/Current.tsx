import { CalendarDays, Image, MapPin, Phone, Printer, Sparkles, BookOpen } from 'lucide-react';
import './_group.css';

const discoverGroups = [
  {
    label: 'Il nostro mondo',
    items: [
      { label: 'Gennaro e Image Studio', description: 'La storia, le persone e i valori dietro ogni fotografia.', icon: Sparkles },
      { label: 'Il libro · Lasciati Trasportare', description: 'Anteprima e download del libro di Gennaro Mazzacane.', icon: BookOpen },
      { label: 'Lo studio ad Aversa', description: 'Dove siamo e come lavoriamo tra Aversa, Napoli e Caserta.', icon: MapPin },
    ],
  },
  {
    label: 'Esperienze',
    items: [
      { label: 'Image Experience', description: 'Configura il servizio del tuo matrimonio, a partire da 2.200 €.', icon: Sparkles },
      { label: 'Stampa le tue foto', description: 'Carica i JPG, configura, paga con PayPal e ritira in sede.', icon: Printer },
      { label: 'Vision', description: 'Film e racconti di matrimonio da guardare e rivivere.', icon: Image },
      { label: 'Sessioni fotografiche', description: 'Scopri le esperienze disponibili e scegli il tuo posto.', icon: CalendarDays },
    ],
  },
  {
    label: 'Il tuo spazio',
    items: [
      { label: 'Accedi alla galleria', description: 'Apri la tua galleria privata e ritrova le fotografie.', icon: Image },
      { label: 'Prenota una consulenza', description: 'Scegli quando sentirci e raccontaci cosa immagini.', icon: Phone },
    ],
  },
];

export function Current() {
  return (
    <div className="min-h-screen bg-[#f7f6f1] text-[#5f7984]">
      <header className="relative z-10 border-b border-[#a0ad9e]/10 bg-white/85 shadow-[0_1px_2px_rgba(0,0,0,0.03)] backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-8">
          <div className="flex h-8 w-8 items-center justify-center border border-[#d9ddd3] text-[7px] font-semibold tracking-wider text-[#7b8580]">IMAGE</div>
          <nav className="flex items-center gap-1 text-[15px] font-medium">
            <a className="rounded-full px-3 py-2">Portfolio</a>
            <a className="rounded-full px-3 py-2">Blog</a>
            <a className="rounded-full px-3 py-2">Idee regalo</a>
            <a className="rounded-full px-3 py-2">Shop online</a>
            <a className="rounded-full px-3 py-2">Recensioni</a>
            <span className="rounded-full bg-[#a0ad9e]/10 px-3 py-2 text-[#4f6752]">Scopri⌃</span>
            <span className="ml-2 rounded-full border border-[#a0ad9e]/25 px-4 py-2 text-sm">Gennaro M…</span>
            <span className="ml-2 rounded-full bg-[#a0ad9e] px-5 py-2 text-sm text-white">Prenota una chiamata</span>
          </nav>
        </div>
      </header>
      <main className="mx-auto grid max-w-7xl grid-cols-2 gap-12 px-10 py-20">
        <div className="space-y-4">
          <p className="text-xs uppercase tracking-[0.3em] text-[#a0ad9e]">Fotografia e video</p>
          <h1 className="font-serif text-6xl leading-[1.02] text-[#5f7984]">Fotografo e video matrimonio ad Aversa</h1>
          <p className="max-w-lg text-lg leading-8 text-[#82938d]">Raccontiamo il vostro giorno con immagini che conservano le emozioni, lasciando spazio alle persone e ai momenti veri.</p>
        </div>
        <div className="min-h-64 rounded-[2rem] bg-gradient-to-br from-[#e6d9cc] via-[#d8dfd2] to-[#becbc3]" />
      </main>
      <section className="absolute left-1/2 top-[78px] z-20 w-[min(720px,calc(100vw-2rem))] -translate-x-1/2 rounded-3xl border border-[#a0ad9e]/15 bg-white/95 p-4 shadow-2xl backdrop-blur-xl">
        <div className="grid gap-3 md:grid-cols-3">
          {discoverGroups.map(group => (
            <div key={group.label} className="rounded-2xl bg-[#f5f5ef]/80 p-2">
              <p className="px-3 pb-2 pt-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#b88472]">{group.label}</p>
              <div className="space-y-1">
                {group.items.map(({ label, description, icon: Icon }) => (
                  <div key={label} className="flex items-start gap-3 rounded-xl px-3 py-3">
                    <span className="mt-0.5 flex h-8 w-8 flex-none items-center justify-center rounded-xl bg-white text-[#667b67] shadow-sm"><Icon className="h-4 w-4" /></span>
                    <span><span className="block text-sm font-semibold text-[#5f7984]">{label}</span><span className="mt-1 block text-xs leading-relaxed text-[#5f7984]/55">{description}</span></span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
