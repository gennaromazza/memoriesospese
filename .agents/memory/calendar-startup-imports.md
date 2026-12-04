---
name: Avvio API e Google Calendar
description: Evitare il caricamento dell'intero registro Google API durante il cold start.
---

Importare a runtime il solo client Google Calendar; gli import di soli tipi possono riferirsi al pacchetto principale.

**Why:** Una pubblicazione ha superato il limite di avvio API di 60 secondi senza tracce di crash. Il profilo locale ha individuato circa 8,8 secondi nel caricamento del registro completo Google API; il client mirato evita questo lavoro inutile. La causa precisa del timeout in produzione non era dimostrabile dai log, quindi non attribuire automaticamente nuovi errori alla stessa dipendenza.

**How to apply:** Preservare autenticazione e metodi Calendar, verificare i test di lettura/scrittura e il caricamento reale del client senza il registro completo. Misurare l'avvio senza attivare worker o inviare notifiche; un successo locale non prova che la successiva pubblicazione sia riuscita.
