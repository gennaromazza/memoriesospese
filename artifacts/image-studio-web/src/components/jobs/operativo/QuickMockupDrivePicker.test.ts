import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import QuickMockupDrivePicker, {
  buildQuickMockupApplyPayload,
  quickMockupPhotoSlots,
} from "./QuickMockupDrivePicker";

const imageFile = { fileId: "drive-image-1", name: "copertina.jpg", mimeType: "image/jpeg" };
const imageBlob = new Blob(["image"], { type: "image/jpeg" });

describe("quick mockup Drive photo positions", () => {
  it.each([
    ["girevole-v4/index.html", ["front", "back"]],
    ["plaza-v2/index.html", ["front", "back"]],
    ["custodia-v1/index.html", ["cover"]],
    ["respiro-v1/index.html", ["cover"]],
    ["scatola-v1/index.html", ["base", "lid", "cover"]],
    ["imagebox-v1/index.html", ["base", "cover"]],
  ])("exposes only image positions supported by %s", (path, expected) => {
    expect(quickMockupPhotoSlots(path).map(slot => slot.id)).toEqual(expected);
  });

  it("does not offer a slot for an unknown renderer", () => {
    expect(quickMockupPhotoSlots("future-renderer/index.html")).toEqual([]);
  });

  it.each([
    ["girevole-v4/index.html", "front", "photo"],
    ["girevole-v4/index.html", "back", "backPhoto"],
    ["plaza-v2/index.html", "front", "photo"],
    ["plaza-v2/index.html", "back", "backPhoto"],
    ["custodia-v1/index.html", "cover", "photo"],
  ] as const)("maps %s slot %s to the renderer photo property", (renderer, slot, property) => {
    expect(buildQuickMockupApplyPayload(renderer, slot, imageBlob, imageFile)).toEqual({
      [property]: {
        id: imageFile.fileId,
        name: imageFile.name,
        source: "saved",
        blob: imageBlob,
      },
    });
  });

  it.each([
    ["respiro-v1/index.html", "cover"],
    ["scatola-v1/index.html", "base"],
    ["scatola-v1/index.html", "lid"],
    ["scatola-v1/index.html", "cover"],
    ["imagebox-v1/index.html", "base"],
    ["imagebox-v1/index.html", "cover"],
  ] as const)("maps %s slot %s to the renderer photo map", (renderer, slot) => {
    expect(buildQuickMockupApplyPayload(renderer, slot, imageBlob, imageFile)).toEqual({
      photos: {
        [slot]: {
          id: imageFile.fileId,
          name: imageFile.name,
          source: "saved",
          blob: imageBlob,
        },
      },
    });
  });

  it("rejects photo positions that the selected renderer does not support", () => {
    expect(buildQuickMockupApplyPayload("custodia-v1/index.html", "back", imageBlob, imageFile)).toBeNull();
    expect(buildQuickMockupApplyPayload("future-renderer/index.html", "cover", imageBlob, imageFile)).toBeNull();
  });

  it("renders the picker entry point disabled when this renderer has no supported image positions", () => {
    const markup = renderToStaticMarkup(createElement(QuickMockupDrivePicker, {
      jobId: "job-1",
      labId: "lab-1",
      rendererPath: "future-renderer/index.html",
      shipments: [],
      onApply: () => undefined,
    }));
    expect(markup).toContain("Scegli foto da Drive");
    expect(markup).toContain("disabled");
  });
});
