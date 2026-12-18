import { describe, expect, it } from "vitest";
import { removePhotoFromViewer } from "./photo-viewer-state";

const photos = [
  { id: "p1", name: "IMG_001.jpg" },
  { id: "p2", name: "IMG_002.jpg" },
  { id: "p3", name: "IMG_003.jpg" },
];

describe("removePhotoFromViewer", () => {
  it("avanza alla foto successiva quando si elimina la foto corrente in mezzo", () => {
    const next = removePhotoFromViewer({ photos, index: 1 }, "p2");
    expect(next).toEqual({
      photos: [photos[0], photos[2]],
      index: 1,
    });
    expect(next?.photos[next.index].id).toBe("p3");
  });

  it("torna alla foto precedente quando si elimina l'ultima foto", () => {
    const next = removePhotoFromViewer({ photos, index: 2 }, "p3");
    expect(next).toEqual({
      photos: [photos[0], photos[1]],
      index: 1,
    });
    expect(next?.photos[next.index].id).toBe("p2");
  });

  it("chiude lo slide (null) quando si elimina l'unica foto rimasta", () => {
    const next = removePhotoFromViewer({ photos: [photos[0]], index: 0 }, "p1");
    expect(next).toBeNull();
  });

  it("mantiene la stessa foto corrente se viene eliminata una foto precedente", () => {
    const next = removePhotoFromViewer({ photos, index: 2 }, "p1");
    expect(next?.index).toBe(1);
    expect(next?.photos[next.index].id).toBe("p3");
  });

  it("restituisce lo stato invariato se l'id non esiste o il viewer è chiuso", () => {
    const state = { photos, index: 0 };
    expect(removePhotoFromViewer(state, "missing")).toBe(state);
    expect(removePhotoFromViewer(null, "p1")).toBeNull();
  });
});
