import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Navigation from "./Navigation";

const fixture = vi.hoisted(() => ({
  isAdmin: false,
  shopAvailable: false,
  printShopAvailable: false,
  location: '/',
  user: { email: "admin@example.com", displayName: "Admin" } as { email: string; displayName: string } | null,
  stateIndex: 0,
  setMenuOpen: vi.fn(),
  createUrl: vi.fn((path: string) => `/studio${path}`),
  shopItems: [] as Array<{ label: string; href: string; description: string }>,
  headerItems: [] as Array<{ label: string; href: string; highlight?: boolean }>,
  mobileItems: [] as Array<{ label: string; href: string; highlight?: boolean }>,
}));

vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: () => {
      fixture.stateIndex += 1;
      return [false, fixture.setMenuOpen];
    },
    useEffect: vi.fn(),
    useId: () => "navigation-test-id",
  };
});
vi.mock("wouter", () => ({
  Link: "a",
  useLocation: () => [fixture.location, vi.fn()],
}));
vi.mock("../context/StudioContext", () => ({
  useStudio: () => ({ studioSettings: { logo: "", name: "Studio" } }),
}));
vi.mock("../hooks/useLogout", () => ({
  useLogout: () => ({ handleLogout: vi.fn() }),
}));
vi.mock("../hooks/useIsAdmin", () => ({
  useIsAdmin: () => fixture.isAdmin,
}));
vi.mock("@/context/FirebaseAuthContext", () => ({
  useFirebaseAuth: () => ({ user: fixture.user, userProfile: null, isLoading: false }),
}));
vi.mock("@/hooks/useGiftShopAvailable", () => ({
  useGiftShopAvailable: () => false,
}));
vi.mock("@/hooks/useShopAvailable", () => ({
  useShopAvailable: () => fixture.shopAvailable,
}));
vi.mock("@/hooks/usePrintShopAvailable", () => ({
  usePrintShopAvailable: () => fixture.printShopAvailable,
}));
vi.mock("@/lib/basePath", () => ({
  createUrl: fixture.createUrl,
}));
vi.mock("@/config/navigation", () => ({
  getDiscoverGroups: () => [],
  getHeaderItems: () => fixture.headerItems,
  getMobileItems: () => fixture.mobileItems,
  getShopItems: () => fixture.shopItems,
}));
vi.mock("./ui/dropdown-menu", () => ({
  DropdownMenu: "div",
  DropdownMenuContent: "div",
  DropdownMenuItem: "div",
  DropdownMenuTrigger: "button",
}));

function collectLinks(node: React.ReactNode): React.ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(collectLinks);
  if (!React.isValidElement<Record<string, any>>(node)) return [];
  return [
    ...(node.type === "a" ? [node] : []),
    ...collectLinks(node.props.children),
  ];
}

function collectButtons(node: React.ReactNode): React.ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(collectButtons);
  if (!React.isValidElement<Record<string, any>>(node)) return [];
  return [
    ...(node.type === "button" ? [node] : []),
    ...collectButtons(node.props.children),
  ];
}

function accountAdminLinks() {
  return collectLinks(Navigation({})).filter(link =>
    String(link.props["data-testid"] || "").includes("account-admin-dashboard"),
  );
}

describe("Navigation account admin dashboard link", () => {
  beforeEach(() => {
    fixture.isAdmin = false;
    fixture.shopAvailable = false;
    fixture.printShopAvailable = false;
    fixture.location = "/";
    fixture.user = { email: "admin@example.com", displayName: "Admin" };
    fixture.stateIndex = 0;
    fixture.shopItems = [];
    fixture.headerItems = [];
    fixture.mobileItems = [];
    fixture.setMenuOpen.mockClear();
    fixture.createUrl.mockClear();
  });

  it("shows the base-path-aware dashboard link in the desktop account dropdown for admins", () => {
    fixture.isAdmin = true;

    const links = accountAdminLinks();

    expect(links).toHaveLength(2);
    expect(links.map(link => link.props["data-testid"])).toEqual([
      "desktop-account-admin-dashboard",
      "mobile-account-admin-dashboard",
    ]);
    expect(links.map(link => link.props.to)).toEqual([
      "/studio/admin/dashboard",
      "/studio/admin/dashboard",
    ]);
    expect(links.map(link => link.props.children[1])).toEqual([" Dashboard admin", " Dashboard admin"]);
    expect(fixture.createUrl).toHaveBeenCalledWith("/admin/dashboard");
  });

  it("closes the mobile account panel after selecting the dashboard link", () => {
    fixture.isAdmin = true;
    const mobileLink = accountAdminLinks().find(
      link => link.props["data-testid"] === "mobile-account-admin-dashboard",
    );

    mobileLink?.props.onClick();

    expect(mobileLink).toBeDefined();
    expect(fixture.setMenuOpen).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps both account menus free of the dashboard link for non-admins", () => {
    expect(accountAdminLinks()).toHaveLength(0);
    expect(collectLinks(Navigation({})).some(link => link.props.to === "/studio/stampa-foto-aversa/i-miei-ordini")).toBe(true);
  });

  it("shows only active storefront links in private-gallery navigation", () => {
    fixture.shopAvailable = true;
    fixture.printShopAvailable = true;
    const links = collectLinks(Navigation({ galleryOwner: "Coppia", galleryCode: "private-code" }));

    expect(links.map(link => link.props.to)).toContain("/studio/stampa-foto-aversa");
    expect(links.map(link => link.props.to)).toContain("/studio/online-shop");
    expect(links.map(link => link.props.to)).not.toContain("/studio/view/private-code");
  });

  it("groups gift cards, photo prints and the storefront under one Shop menu on desktop and mobile", () => {
    fixture.headerItems = [
      { label: "Portfolio", href: "/portfolio" },
      { label: "Blog", href: "/blog" },
      { label: "Recensioni", href: "/#recensioni" },
    ];
    fixture.mobileItems = [...fixture.headerItems];
    fixture.shopItems = [
      { label: "Idee regalo", href: "/regala", description: "Regala un’esperienza fotografica." },
      { label: "Stampe foto online", href: "/stampa-foto-aversa", description: "Ordina le tue stampe." },
      { label: "Shop prodotti", href: "/online-shop", description: "Scopri i prodotti disponibili." },
    ];
    const tree = Navigation({});
    const links = collectLinks(tree);
    const buttons = collectButtons(tree);

    for (const href of ["/studio/regala", "/studio/stampa-foto-aversa", "/studio/online-shop"]) {
      expect(links.filter(link => link.props.to === href)).toHaveLength(2);
    }
    expect(buttons.filter(button => button.props["aria-label"] === "Apri il menu Shop online")).toHaveLength(1);
    expect(buttons.filter(button => button.props["data-testid"] === "mobile-shop-menu-trigger")).toHaveLength(1);
    expect(buttons.some(button => button.props["aria-label"] === "Apri il menu Scopri")).toBe(true);
  });

  it("does not show unavailable storefronts in private-gallery navigation", () => {
    const links = collectLinks(Navigation({ galleryOwner: "Coppia", galleryCode: "private-code" }));
    expect(links.map(link => link.props.to)).not.toContain("/studio/stampa-foto-aversa");
    expect(links.map(link => link.props.to)).not.toContain("/studio/online-shop");
  });

  it("keeps order histories separate and selects the one matching the active storefront", () => {
    fixture.location = '/studio/online-shop/ordine/conferma';
    const shopLinks = collectLinks(Navigation({}));
    expect(shopLinks.map(link => link.props.to)).toContain('/studio/online-shop/i-miei-ordini');
    expect(shopLinks.map(link => link.props.to)).not.toContain('/studio/stampa-foto-aversa/i-miei-ordini');

    fixture.location = '/stampa-foto-aversa/ordine';
    const printLinks = collectLinks(Navigation({}));
    expect(printLinks.map(link => link.props.to)).toContain('/studio/stampa-foto-aversa/i-miei-ordini');
    expect(printLinks.map(link => link.props.to)).not.toContain('/studio/online-shop/i-miei-ordini');
  });
});
