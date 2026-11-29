// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HomepageImage from "./HomepageImage";

describe("HomepageImage", () => {
  it("keeps its frame and shows an unavailable state when the source fails", () => {
    const { container } = render(
      <HomepageImage
        src="/missing-cover.webp"
        alt="Copertina del matrimonio"
        frameClassName="aspect-[4/3] bg-cream/50"
      />,
    );

    const frame = screen.getByRole("img", { name: "Copertina del matrimonio" });
    expect(frame.className).toContain("aspect-[4/3]");
    expect(container.querySelector("img")?.className).toContain("object-cover");

    fireEvent.error(container.querySelector("img")!);
    expect(screen.getByText("Immagine non disponibile")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Copertina del matrimonio" }).className)
      .toContain("aspect-[4/3]");
  });

  it("renders a composed fallback when no image URL was supplied", () => {
    render(
      <HomepageImage
        alt="Anteprima"
        frameClassName="aspect-square bg-beige"
      />,
    );

    expect(screen.getByText("Immagine in arrivo")).toBeTruthy();
  });

  it("hides decorative images from screen readers", () => {
    const { container } = render(
      <HomepageImage
        src="/decorative-cover.webp"
        alt="Titolo già mostrato nella card"
        decorative
        frameClassName="aspect-square"
      />,
    );

    expect(screen.queryByRole("img", { name: "Titolo già mostrato nella card" }))
      .toBeNull();
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });
});
