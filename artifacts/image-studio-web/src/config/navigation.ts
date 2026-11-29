import {
  BookOpen,
  CalendarDays,
  Camera,
  Clapperboard,
  Gift,
  Image,
  MapPin,
  Phone,
  Printer,
  ShoppingBag,
  Sparkles,
  Star,
} from 'lucide-react';

export interface NavItem {
  label: string;
  href: string;
  icon?: any;
  external?: boolean;
  showInHeader?: boolean;
  showInFooter?: boolean;
  showInMobile?: boolean;
  mobileOrder?: number;
  highlight?: boolean;
  /** Si mostra solo quando la funzione è disponibile (per esempio con almeno un regalo in vendita). */
  requires?: 'giftShop' | 'shop' | 'printShop';
}

/** Funzioni del sito che possono essere spente: le voci collegate compaiono solo se attive. */
export interface NavAvailability {
  giftShop?: boolean;
  shop?: boolean;
  printShop?: boolean;
}

const isAvailable = (item: NavItem, availability: NavAvailability) =>
  !item.requires || availability[item.requires] === true;

export interface SocialLink {
  name: string;
  href: string;
  icon: 'facebook' | 'instagram' | 'twitter' | 'google';
}

export interface DiscoverNavItem extends NavItem {
  description: string;
}

export interface DiscoverNavGroup {
  label: string;
  items: DiscoverNavItem[];
}

export const mainNavItems: NavItem[] = [
  {
    label: 'Portfolio',
    href: '/portfolio',
    icon: Camera,
    showInHeader: true,
    showInFooter: true,
    showInMobile: true,
    mobileOrder: 1,
  },
  {
    label: 'Blog',
    href: '/blog',
    icon: BookOpen,
    showInHeader: true,
    showInFooter: true,
    showInMobile: true,
    mobileOrder: 2,
  },
  {
    label: 'Recensioni',
    href: '/#recensioni',
    icon: Star,
    showInHeader: true,
    showInFooter: true,
    showInMobile: true,
    mobileOrder: 3,
  },
  {
    label: 'Prenota una chiamata',
    href: '/consulenze',
    icon: Phone,
    showInHeader: true,
    showInFooter: false,
    showInMobile: true,
    mobileOrder: 4,
    highlight: true,
  },
];

/** Destinazioni commerciali raccolte sotto un solo pulsante nel menu principale. */
export const shopNavItems: DiscoverNavItem[] = [
  {
    label: 'Idee regalo',
    href: '/regala',
    icon: Gift,
    description: 'Regala un’esperienza fotografica o una gift card.',
    showInFooter: true,
    requires: 'giftShop',
  },
  {
    label: 'Stampe foto online',
    href: '/stampa-foto-aversa',
    icon: Printer,
    description: 'Carica le immagini, configura e ordina le tue stampe.',
    showInFooter: true,
    requires: 'printShop',
  },
  {
    label: 'Shop prodotti',
    href: '/online-shop',
    icon: ShoppingBag,
    description: 'Scopri i prodotti disponibili nello shop online.',
    showInFooter: true,
    requires: 'shop',
  },
];

/**
 * Pagine pubbliche utili ma troppo numerose per la navigazione principale.
 * Sono raccolte in un unico menu editoriale, disponibile sia desktop sia mobile.
 */
export const discoverNavGroups: DiscoverNavGroup[] = [
  {
    label: 'Il nostro mondo',
    items: [
      {
        label: 'Gennaro e Image Studio',
        href: '/storie',
        icon: Sparkles,
        description: 'La storia, le persone e i valori dietro ogni fotografia.',
        showInFooter: true,
      },
      {
        label: 'Il libro · Lasciati Trasportare',
        href: '/lasciati-trasportare',
        icon: BookOpen,
        description: 'Anteprima e download del libro di Gennaro Mazzacane.',
        showInFooter: true,
      },
      {
        label: 'Lo studio ad Aversa',
        href: '/fotografo-aversa',
        icon: MapPin,
        description: 'Dove siamo e come lavoriamo tra Aversa, Napoli e Caserta.',
        showInFooter: true,
      },
    ],
  },
  {
    label: 'Esperienze',
    items: [
      {
        label: 'Image Experience',
        href: '/image-experience',
        icon: Sparkles,
        description: 'Configura il servizio del tuo matrimonio, a partire da 2.200 €.',
        showInFooter: true,
      },
      {
        label: 'Vision',
        href: '/vision',
        icon: Clapperboard,
        description: 'Film e racconti di matrimonio da guardare e rivivere.',
        showInFooter: true,
      },
      {
        label: 'Sessioni fotografiche',
        href: '/prenota',
        icon: CalendarDays,
        description: 'Scopri le esperienze disponibili e scegli il tuo posto.',
        showInFooter: true,
      },
    ],
  },
  {
    label: 'Il tuo spazio',
    items: [
      {
        label: 'Accedi alla galleria',
        href: '/accesso-galleria',
        icon: Image,
        description: 'Apri la tua galleria privata e ritrova le fotografie.',
        showInFooter: true,
      },
      {
        label: 'Prenota una consulenza',
        href: '/consulenze',
        icon: Phone,
        description: 'Scegli quando sentirci e raccontaci cosa immagini.',
        showInFooter: true,
      },
    ],
  },
];

export const socialLinks: SocialLink[] = [
  {
    name: 'Facebook',
    href: 'https://www.facebook.com/gennaromazzacanefotografo/?locale=it_IT',
    icon: 'facebook',
  },
  {
    name: 'Google Reviews',
    href: 'https://share.google/SW1hp2vnc9Csiwfkc',
    icon: 'google',
  },
];

export const getHeaderItems = (availability: NavAvailability = {}) =>
  mainNavItems.filter(item => item.showInHeader && isAvailable(item, availability));
export const getFooterItems = (availability: NavAvailability = {}) => [
  ...mainNavItems.filter(item => item.showInFooter && isAvailable(item, availability)),
  ...shopNavItems.filter(item => item.showInFooter && isAvailable(item, availability)),
  ...discoverNavGroups.flatMap(group => group.items).filter(item => item.showInFooter && isAvailable(item, availability)),
];
export const getShopItems = (availability: NavAvailability = {}) =>
  shopNavItems.filter(item => isAvailable(item, availability));
export const getDiscoverGroups = (availability: NavAvailability = {}) =>
  discoverNavGroups
    .map(group => ({ ...group, items: group.items.filter(item => isAvailable(item, availability)) }))
    .filter(group => group.items.length > 0);
export const getMobileItems = (availability: NavAvailability = {}) =>
  mainNavItems
    .filter(item => item.showInMobile && isAvailable(item, availability))
    .sort((a, b) => (a.mobileOrder || 99) - (b.mobileOrder || 99));
