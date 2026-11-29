import { expect, test, type Locator, type Page } from "@playwright/test";

const viewports = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
];

async function installImageNetworkConditions(page: Page) {
  const port = process.env.HOMEPAGE_IMAGES_E2E_PORT || "4186";
  const baseOrigin = `http://127.0.0.1:${port}`;
  const delayedImagePath = "/images/print-service/travel-polaroid-prints.jpg";
  let delayedImageRequested = false;

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== baseOrigin) {
      await route.abort();
      return;
    }
    if (url.pathname === "/e2e/missing-portfolio-photo.jpg") {
      await route.abort("failed");
      return;
    }
    if (url.pathname === delayedImagePath) {
      delayedImageRequested = true;
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });

  return {
    waitForDelayedImage: async () => {
      await expect.poll(() => delayedImageRequested).toBe(true);
    },
  };
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  expect(bounds, "the image frame should have a visible layout box").not.toBeNull();
  return bounds!;
}

async function expectAspectRatio(locator: Locator, ratio: number) {
  const bounds = await box(locator);
  expect(Math.abs(bounds.width / bounds.height - ratio)).toBeLessThan(0.025);
}

async function expectCoverImage(frame: Locator, expectedOrientation: "landscape" | "portrait") {
  const image = frame.locator("img").first();
  await expect(image).toHaveJSProperty("complete", true);
  const imageMetrics = await image.evaluate((element: HTMLImageElement) => ({
    naturalWidth: element.naturalWidth,
    naturalHeight: element.naturalHeight,
    objectFit: getComputedStyle(element).objectFit,
  }));
  expect(imageMetrics.naturalWidth).toBeGreaterThan(0);
  expect(imageMetrics.naturalHeight).toBeGreaterThan(0);
  expect(imageMetrics.objectFit).toBe("cover");
  if (expectedOrientation === "landscape") {
    expect(imageMetrics.naturalWidth).toBeGreaterThan(imageMetrics.naturalHeight);
  } else {
    expect(imageMetrics.naturalHeight).toBeGreaterThan(imageMetrics.naturalWidth);
  }
}

for (const viewport of viewports) {
  test(`la Home riempie i riquadri su ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const networkConditions = await installImageNetworkConditions(page);

    await page.goto("/");
    const heroFrame = page.getByTestId("homepage-hero-image-frame");
    const campaignFrame = page.getByRole("img", { name: "Campagna con immagine verticale" });
    const storyFrame = page.getByRole("img", {
      name: "Gennaro Mazzacane - Fotografo Professionista",
    });
    const portfolioGrid = page.locator('[class*="grid-cols-2"]').filter({
      has: page.getByRole("img", { name: "Portfolio landscape - matrimonio" }),
    }).first();
    const landscapePortfolioFrame = page.getByRole("img", {
      name: "Portfolio landscape - matrimonio",
    });
    const portraitPortfolioFrame = page.getByRole("img", {
      name: "Portfolio portrait - matrimonio",
    });
    const unavailablePortfolioFrame = page.getByRole("img", {
      name: "Portfolio unavailable - matrimonio",
    });

    await expect(heroFrame.locator('img[alt="Slideshow landscape"]')).toBeVisible();
    await expect(campaignFrame).toBeVisible();
    await expect(storyFrame).toBeAttached();
    await expect(landscapePortfolioFrame).toBeAttached();
    await expect(portraitPortfolioFrame).toBeAttached();
    await expect(portfolioGrid).toBeAttached();

    await expectAspectRatio(heroFrame, 3 / 2);
    await expectAspectRatio(storyFrame, 3 / 4);
    await expectAspectRatio(landscapePortfolioFrame, 1);
    await expectAspectRatio(portraitPortfolioFrame, 1);
    await expectAspectRatio(unavailablePortfolioFrame, 1);
    await expectAspectRatio(campaignFrame, viewport.width < 640 ? 4 / 3 : 16 / 7);

    await expectCoverImage(heroFrame, "landscape");
    await storyFrame.scrollIntoViewIfNeeded();
    await expectCoverImage(storyFrame, "portrait");
    await landscapePortfolioFrame.scrollIntoViewIfNeeded();
    await expectCoverImage(landscapePortfolioFrame, "landscape");
    await portraitPortfolioFrame.scrollIntoViewIfNeeded();
    await expectCoverImage(portraitPortfolioFrame, "portrait");
    await unavailablePortfolioFrame.scrollIntoViewIfNeeded();
    await expect(unavailablePortfolioFrame.getByText("Immagine non disponibile")).toBeVisible();

    const campaignButton = page.getByRole("button", { name: "Prenota Subito" });
    await campaignFrame.scrollIntoViewIfNeeded();
    await networkConditions.waitForDelayedImage();
    const campaignFrameBeforeLoad = await box(campaignFrame);
    const campaignButtonBeforeLoad = await box(campaignButton);
    await expect(campaignFrame.locator("img")).toHaveJSProperty("complete", true);
    await expectCoverImage(campaignFrame, "portrait");
    const campaignFrameAfterLoad = await box(campaignFrame);
    const campaignButtonAfterLoad = await box(campaignButton);

    expect(Math.abs(campaignFrameAfterLoad.height - campaignFrameBeforeLoad.height)).toBeLessThan(1);
    expect(Math.abs(campaignButtonAfterLoad.y - campaignButtonBeforeLoad.y)).toBeLessThan(1);
  });
}

test("la Home espone nomi utili e nasconde le immagini decorative", async ({ page }) => {
  await page.goto("/");

  const hero = page.getByTestId("homepage-hero-image-frame");
  await expect(hero.getByRole("img", { name: "Slideshow landscape" })).toBeAttached();
  await expect(hero.getByRole("img", { name: "Fotografia di matrimonio in evidenza" }))
    .toHaveCount(0);
  await expect(
    hero.locator('img[alt="Fotografia di matrimonio in evidenza"]'),
  ).toHaveCount(1);
  await expect(
    page.getByRole("img", { name: "Campagna con immagine verticale" }),
  ).toBeAttached();
  await expect(
    page.getByRole("img", { name: "Portfolio landscape - matrimonio" }),
  ).toBeAttached();
  await expect(page.getByRole("heading", { name: "Image Vision" })).toBeAttached();
  await expect(
    page.getByRole("heading", { name: "Il filmato del matrimonio sulla costa" }),
  ).toBeAttached();
  await expect(
    page.getByRole("img", { name: "Il filmato del matrimonio sulla costa" }),
  ).toHaveCount(0);

  const printImage = page.getByRole("img", {
    name: "Stampe fotografiche disposte su un tavolo",
  });
  await printImage.scrollIntoViewIfNeeded();
  await expect(printImage).toBeAttached();
  await expect(
    page.getByRole("img", { name: "Fotografie di viaggio stampate su carta fotografica" }),
  ).toHaveCount(0);

  await expect(
    page.getByRole("heading", { name: "Come scegliere il fotografo di matrimonio" }),
  ).toBeAttached();
  await expect(
    page.getByRole("img", { name: "Come scegliere il fotografo di matrimonio" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Un matrimonio in Costiera" }),
  ).toHaveCount(1);
});
