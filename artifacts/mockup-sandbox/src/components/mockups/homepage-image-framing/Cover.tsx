import "./_group.css";
import HomepageImageCover from "./_HomepageImageCover";

const imageSrc = "/__mockup/images/homepage-image-sample.webp";
const panelStyle = {
  backgroundColor: "#f5f3ec",
  border: "1px solid #d8d1c0",
  borderRadius: "18px",
  overflow: "hidden",
};

export function Cover() {
  return (
    <main
      className="min-h-screen p-6 text-[#455f69]"
      style={{ backgroundColor: "#f7f6f0", fontFamily: "Raleway, sans-serif" }}
    >
      <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#71847a]">Immagini Home · riempiono il riquadro</p>
      <h1 className="mb-2 font-['Playfair_Display'] text-3xl">Foto adattata al contenitore</h1>
      <p className="mb-6 max-w-2xl text-sm leading-6 text-[#687b78]">
        L’immagine copre tutto il riquadro senza deformarsi; l’eccedenza viene tagliata ai bordi.
      </p>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <section className="min-w-0">
          <h2 className="mb-2 text-sm font-semibold">Scheda · 4:3</h2>
          <div style={panelStyle}>
            <HomepageImageCover src={imageSrc} alt="Una coppia sceglie le fotografie insieme" frameClassName="aspect-[4/3] w-full" />
          </div>
        </section>
        <section className="min-w-0">
          <h2 className="mb-2 text-sm font-semibold">Campagna · 16:7</h2>
          <div style={panelStyle}>
            <HomepageImageCover src={imageSrc} alt="Una coppia sceglie le fotografie insieme" frameClassName="aspect-[16/7] w-full" />
          </div>
        </section>
      </div>
    </main>
  );
}
