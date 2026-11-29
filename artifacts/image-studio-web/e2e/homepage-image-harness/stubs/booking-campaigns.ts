export async function getActiveCampaigns() {
  return [
    {
      id: "homepage-image-campaign",
      nome: "Campagna con immagine verticale",
      code: "homepage-image-test",
      dataInizio: new Date("2026-01-01T00:00:00.000Z"),
      dataFine: new Date("2027-12-31T00:00:00.000Z"),
      immagineSlider: "/images/print-service/travel-polaroid-prints.jpg",
      descrizione: "Immagine di prova con caricamento lento.",
    },
  ];
}
