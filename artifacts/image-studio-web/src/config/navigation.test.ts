import { describe, expect, it } from 'vitest';
import { getDiscoverGroups, getFooterItems, getHeaderItems, getMobileItems, getShopItems } from './navigation';

describe('public navigation', () => {
  it('keeps shopping destinations together instead of mixing them into the main links and Scopri', () => {
    const headerLabels = getHeaderItems().map((item) => item.label);
    const discoverItems = getDiscoverGroups({ printShop: true }).flatMap((group) => group.items);
    const shopItems = getShopItems({ giftShop: true, shop: true, printShop: true });

    expect(headerLabels).toEqual(['Portfolio', 'Blog', 'Recensioni', 'Prenota una chiamata']);
    expect(getHeaderItems().find((item) => item.label === 'Recensioni')?.href).toBe('/#recensioni');
    expect(getDiscoverGroups({ printShop: true }).map((group) => group.label)).toEqual([
      'Il nostro mondo', 'Esperienze', 'Il tuo spazio',
    ]);
    expect(discoverItems.map((item) => item.href)).not.toContain('/stampa-foto-aversa');
    expect(shopItems.map((item) => item.label)).toEqual([
      'Idee regalo', 'Stampe foto online', 'Shop prodotti',
    ]);
    expect(shopItems.map((item) => item.href)).toEqual([
      '/regala', '/stampa-foto-aversa', '/online-shop',
    ]);
  });

  it('shows gift ideas in the Shop menu and footer only while the gift shop is active', () => {
    for (const get of [getShopItems, getFooterItems]) {
      expect(get().some((item) => item.href === '/regala')).toBe(false);
      expect(get({ giftShop: false }).some((item) => item.href === '/regala')).toBe(false);
      expect(get({ giftShop: true }).some((item) => item.href === '/regala')).toBe(true);
    }
    expect(getHeaderItems({ giftShop: true }).some((item) => item.href === '/regala')).toBe(false);
    expect(getMobileItems({ giftShop: true }).some((item) => item.href === '/regala')).toBe(false);
    expect(getShopItems({ giftShop: true }).find((item) => item.href === '/regala')?.label).toBe('Idee regalo');
  });

  it('shows the Shop products destination only while the storefront is active', () => {
    for (const get of [getShopItems, getFooterItems]) {
      expect(get().some((item) => item.href === '/online-shop')).toBe(false);
      expect(get({ shop: false }).some((item) => item.href === '/online-shop')).toBe(false);
      expect(get({ shop: true }).some((item) => item.href === '/online-shop')).toBe(true);
    }
    expect(getHeaderItems({ shop: true }).some((item) => item.href === '/online-shop')).toBe(false);
    expect(getMobileItems({ shop: true }).some((item) => item.href === '/online-shop')).toBe(false);
    expect(getShopItems({ shop: true }).find((item) => item.href === '/online-shop')?.label).toBe('Shop prodotti');
  });

  it('shows photo printing only in the Shop menu and footer while its catalog is active', () => {
    expect(getShopItems().some((item) => item.href === '/stampa-foto-aversa')).toBe(false);
    expect(getFooterItems().some((item) => item.href === '/stampa-foto-aversa')).toBe(false);
    expect(getShopItems({ printShop: false }).some((item) => item.href === '/stampa-foto-aversa')).toBe(false);
    expect(getShopItems({ printShop: true }).some((item) => item.href === '/stampa-foto-aversa')).toBe(true);
    expect(getFooterItems({ printShop: true }).some((item) => item.href === '/stampa-foto-aversa')).toBe(true);
    expect(getDiscoverGroups({ printShop: true }).flatMap(group => group.items)
      .some(item => item.href === '/stampa-foto-aversa')).toBe(false);
  });

  it('keeps editorial destinations separate and does not expose private or QR routes', () => {
    const discoverPaths = getDiscoverGroups({ printShop: true }).flatMap((group) => group.items.map((item) => item.href));

    expect(discoverPaths).toEqual([
      '/storie',
      '/lasciati-trasportare',
      '/fotografo-aversa',
      '/image-experience',
      '/vision',
      '/prenota',
      '/accesso-galleria',
      '/consulenze',
    ]);
    expect(discoverPaths).not.toContain('/ospiti');
    expect(new Set(discoverPaths).size).toBe(discoverPaths.length);
  });
});
