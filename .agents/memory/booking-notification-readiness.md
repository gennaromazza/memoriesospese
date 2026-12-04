---
name: Attesa dei dati per i collegamenti alle prenotazioni
description: Distinguere una cache disponibile dal completamento della ricerca nella campagna richiesta.
---

I collegamenti a una prenotazione devono attendere una risposta server per l'ambito richiesto prima di concludere che la prenotazione non esiste.

**Why:** Passando dalle campagne attive all'elenco completo può essere già presente una cache vuota o parziale; il caricamento può risultare concluso prima che il nuovo ascolto risponda. Una risposta di cache non prova l'assenza del record.

**How to apply:** Nei percorsi di navigazione mirata, distinguere disponibilità della cache e conferma server del nuovo ambito. Attendere separatamente il reset dei filtri, la pagina di destinazione e il montaggio della scheda.
