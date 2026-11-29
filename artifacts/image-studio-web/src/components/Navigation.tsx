import { Fragment, useState, useEffect, useId } from "react";
import { Link, useLocation } from "wouter";
import { useStudio } from "../context/StudioContext";
import { ChevronDown, LayoutDashboard, LogIn, LogOut, Menu, ShoppingBag, UserRound, X } from "lucide-react";
import { createUrl } from "@/lib/basePath";
import { useLogout } from "../hooks/useLogout";
import { useIsAdmin } from "../hooks/useIsAdmin";
import { useFirebaseAuth } from "@/context/FirebaseAuthContext";
import { Button } from "@/components/ui/button";
import { getDiscoverGroups, getHeaderItems, getMobileItems, getShopItems } from "@/config/navigation";
import { useGiftShopAvailable } from "@/hooks/useGiftShopAvailable";
import { useShopAvailable } from "@/hooks/useShopAvailable";
import { usePrintShopAvailable } from "@/hooks/usePrintShopAvailable";
import { ShopCartLink } from "@/features/shop/ShopCartLink";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface NavigationProps {
  isAdminNav?: boolean;
  galleryOwner?: string;
  galleryCode?: string;
}

export default function Navigation({ isAdminNav = false, galleryOwner, galleryCode }: NavigationProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isDiscoverOpen, setIsDiscoverOpen] = useState(false);
  const [isShopMenuOpen, setIsShopMenuOpen] = useState(false);
  const discoverContentId = useId();
  const shopContentId = useId();
  const [location, navigate] = useLocation();
  const { studioSettings } = useStudio();
  const { handleLogout } = useLogout();
  const isAdmin = useIsAdmin();
  const { user, userProfile, isLoading: authLoading } = useFirebaseAuth();
  const giftShop = useGiftShopAvailable();
  const shop = useShopAvailable();
  const printShop = usePrintShopAvailable();
  const accountName = userProfile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'Account';
  const isShopJourney = /(?:^|\/)online-shop(?:\/|$)/.test(location);
  const accountOrdersHref = isShopJourney ? '/online-shop/i-miei-ordini' : '/stampa-foto-aversa/i-miei-ordini';
  const accountOrdersLabel = isShopJourney ? 'Ordini shop online' : 'Ordini di stampe';
  const accountLoginHref = isShopJourney ? '/online-shop/ordine' : '/stampa-foto-aversa/ordine#accesso';

  // Lock body scroll when mobile menu is open
  useEffect(() => {
    if (isMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMenuOpen]);

  // Admin navigation bar
  if (isAdminNav) {
    return (
      <nav className="bg-blue-gray">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16">
            <div className="flex">
              <div className="flex-shrink-0 flex items-center">
                <h1 className="text-off-white font-playfair font-semibold text-2xl">Admin Dashboard</h1>
              </div>
              <div className="ml-6 flex items-center space-x-4">
                <a
                  href={createUrl("/")}
                  className="text-white text-sm hover:text-sage"
                >
                  Vai al sito
                </a>
              </div>
            </div>
            <div className="flex items-center">
              <button
                onClick={handleLogout}
                className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-blue-gray bg-opacity-20 hover:bg-opacity-30"
              >
                Esci
              </button>
            </div>
          </div>
        </div>
      </nav>
    );
  }

  // Gallery navigation bar (when viewing a specific gallery)
  // Public-facing: nessun avatar/profilo/logout visibile. Solo gli admin
  // hanno una scorciatoia discreta verso il pannello.
  if (galleryOwner) {
    return (
      <nav className="bg-white/90 backdrop-blur-lg shadow-sm mobile-gallery-nav">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            <div className="flex-shrink-0 flex items-center">
              <Link href={createUrl("/")} className="flex items-center">
                {studioSettings.logo ? (
                  <img
                    src={studioSettings.logo}
                    alt={`${studioSettings.name} Logo`}
                    className="h-10 w-auto"
                  />
                ) : (
                  <span className="text-blue-gray font-playfair font-semibold text-xl cursor-pointer">
                    {studioSettings.name || "Image Studio Fotografico"}
                  </span>
                )}
              </Link>
            </div>
            <div className="ml-3 flex min-w-0 items-center justify-end gap-2 md:ml-6 md:gap-3">
              <ShopCartLink />
              <span className="hidden sm:inline-block px-3 py-1.5 rounded-full text-blue-gray bg-sage/10 text-sm font-medium">
                Galleria di <span>{galleryOwner}</span>
              </span>
              {(printShop || shop) && (
                <div className="flex items-center gap-1" aria-label="Altri prodotti Image Studio">
                  {printShop && (
                    <Link
                      to={createUrl('/stampa-foto-aversa')}
                      className="rounded-full border border-sage/25 px-3 py-2 text-xs font-semibold text-blue-gray hover:bg-sage/10 sm:text-sm"
                    >
                      Stampe
                    </Link>
                  )}
                  {shop && (
                    <Link
                      to={createUrl('/online-shop')}
                      className="rounded-full border border-sage/25 px-3 py-2 text-xs font-semibold text-blue-gray hover:bg-sage/10 sm:text-sm"
                    >
                      Shop online
                    </Link>
                  )}
                </div>
              )}

              {/* Pulsante Richiedi Password - solo per non-admin */}
              {galleryCode && !isAdmin && (
                <Button
                  onClick={() => navigate(createUrl(`/request-password/${galleryCode}`))}
                  className="bg-terracotta hover:bg-terracotta/90 text-white rounded-full"
                  size="sm"
                >
                  <svg className="h-4 w-4 mr-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                  </svg>
                  <span className="hidden sm:inline">Richiedi Password</span>
                </Button>
              )}

              {/* Scorciatoia admin discreta (visibile solo all'admin loggato) */}
              {isAdmin && (
                <Link
                  to={createUrl('/admin/dashboard')}
                  className="text-xs text-blue-gray/60 hover:text-sage transition-colors"
                  data-testid="link-admin-gallery"
                >
                  Pannello
                </Link>
              )}
            </div>
          </div>
        </div>
      </nav>
    );
  }

  // Default public navigation bar (homepage e tutte le pagine pubbliche)
  const headerItems = getHeaderItems({ giftShop, shop });
  const mobileItems = getMobileItems({ giftShop, shop });
  const discoverGroups = getDiscoverGroups({ giftShop, shop, printShop });
  const shopItems = getShopItems({ giftShop, shop, printShop });

  return (
    <nav className="fixed top-0 w-full z-50 bg-white/85 backdrop-blur-xl border-b border-sage/10 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          {/* Logo */}
          <div className="flex-shrink-0 flex items-center">
            <Link to={createUrl("/")} className="flex items-center group">
              {studioSettings.logo ? (
                <img
                  src={studioSettings.logo}
                  alt={`${studioSettings.name} Logo`}
                  className="h-9 w-auto transition-transform duration-300 group-hover:scale-105"
                />
              ) : (
                <span className="text-blue-gray font-playfair font-semibold text-xl tracking-wide cursor-pointer transition-colors duration-300 group-hover:text-sage">
                  iMaGe <span className="text-sage">Studio</span>
                </span>
              )}
            </Link>
          </div>

          {/* Desktop nav */}
          <div className="hidden md:flex md:items-center md:gap-1">
            <ShopCartLink />
            {headerItems.filter(i => !i.highlight).map((item) => {
              const className = "relative text-[15px] font-medium text-blue-gray/85 hover:text-sage px-3.5 py-2 rounded-full transition-colors duration-200";

              const link = item.href.includes('#') ? (
                <a href={createUrl(item.href)} className={className}>
                  {item.label}
                </a>
              ) : (
                <Link to={createUrl(item.href)} className={className}>
                  {item.label}
                </Link>
              );

              return (
                <Fragment key={item.href}>
                  {link}
                  {item.href === '/blog' && shopItems.length > 0 && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="group inline-flex items-center gap-1 rounded-full px-3.5 py-2 text-[15px] font-medium text-blue-gray/85 outline-none transition-colors duration-200 hover:text-sage focus-visible:ring-2 focus-visible:ring-sage/40 data-[state=open]:bg-sage/10 data-[state=open]:text-dark-sage"
                          aria-label="Apri il menu Shop online"
                        >
                          Shop online
                          <ChevronDown className="h-4 w-4 transition-transform duration-200 group-data-[state=open]:rotate-180" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        sideOffset={12}
                        className="w-[min(680px,calc(100vw-2rem))] rounded-3xl border-sage/15 bg-white/95 p-4 shadow-2xl backdrop-blur-xl"
                      >
                        <div className="grid gap-2 sm:grid-cols-3">
                          {shopItems.map((item) => {
                            const Icon = item.icon;
                            return (
                              <DropdownMenuItem key={item.href} asChild className="cursor-pointer rounded-2xl p-0 focus:bg-sage/10">
                                <Link
                                  to={createUrl(item.href)}
                                  className="flex min-h-28 items-start gap-3 rounded-2xl bg-off-white/70 px-3 py-4 text-left outline-none"
                                >
                                  {Icon && (
                                    <span className="mt-0.5 flex h-8 w-8 flex-none items-center justify-center rounded-xl bg-white text-dark-sage shadow-sm">
                                      <Icon className="h-4 w-4" />
                                    </span>
                                  )}
                                  <span>
                                    <span className="block text-sm font-semibold text-blue-gray">{item.label}</span>
                                    <span className="mt-1 block text-xs leading-relaxed text-blue-gray/55">{item.description}</span>
                                  </span>
                                </Link>
                              </DropdownMenuItem>
                            );
                          })}
                        </div>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </Fragment>
              );
            })}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="group inline-flex items-center gap-1 rounded-full px-3.5 py-2 text-[15px] font-medium text-blue-gray/85 outline-none transition-colors duration-200 hover:text-sage focus-visible:ring-2 focus-visible:ring-sage/40 data-[state=open]:bg-sage/10 data-[state=open]:text-dark-sage"
                  aria-label="Apri il menu Scopri"
                >
                  Scopri
                  <ChevronDown className="h-4 w-4 transition-transform duration-200 group-data-[state=open]:rotate-180" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={12}
                className="w-[min(720px,calc(100vw-2rem))] rounded-3xl border-sage/15 bg-white/95 p-4 shadow-2xl backdrop-blur-xl"
              >
                <div className="grid gap-3 md:grid-cols-3">
                  {discoverGroups.map((group) => (
                    <div key={group.label} className="rounded-2xl bg-off-white/70 p-2">
                      <p className="px-3 pb-2 pt-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-terracotta">
                        {group.label}
                      </p>
                      <div className="space-y-1">
                        {group.items.map((item) => {
                          const Icon = item.icon;
                          return (
                            <DropdownMenuItem key={item.href} asChild className="cursor-pointer rounded-xl p-0 focus:bg-sage/10">
                              <Link
                                to={createUrl(item.href)}
                                className="flex items-start gap-3 rounded-xl px-3 py-3 text-left outline-none"
                              >
                                {Icon && (
                                  <span className="mt-0.5 flex h-8 w-8 flex-none items-center justify-center rounded-xl bg-white text-dark-sage shadow-sm">
                                    <Icon className="h-4 w-4" />
                                  </span>
                                )}
                                <span>
                                  <span className="block text-sm font-semibold text-blue-gray">{item.label}</span>
                                  <span className="mt-1 block text-xs leading-relaxed text-blue-gray/55">{item.description}</span>
                                </span>
                              </Link>
                            </DropdownMenuItem>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
            {!authLoading && (user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="ml-1 inline-flex max-w-40 items-center gap-2 rounded-full border border-sage/25 bg-white px-3.5 py-2 text-[14px] font-semibold text-blue-gray transition hover:border-sage/50 hover:bg-sage/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/40"
                    aria-label="Apri la tua area personale"
                  >
                    <UserRound className="h-4 w-4 flex-none text-dark-sage" aria-hidden="true" />
                    <span className="truncate">{accountName}</span>
                    <ChevronDown className="h-3.5 w-3.5 flex-none text-blue-gray/45" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={12} className="w-64 rounded-2xl border-sage/20 bg-white p-2 shadow-xl">
                  <div className="px-3 pb-3 pt-2">
                    <p className="truncate text-sm font-semibold text-blue-gray">{accountName}</p>
                    <p className="mt-0.5 truncate text-xs text-blue-gray/50">{user.email}</p>
                  </div>
                  <div className="border-t border-sage/15 pt-1">
                    {isAdmin && (
                      <DropdownMenuItem asChild className="cursor-pointer rounded-xl p-0 focus:bg-sage/10">
                        <Link
                          to={createUrl('/admin/dashboard')}
                          data-testid="desktop-account-admin-dashboard"
                          className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-blue-gray"
                        >
                          <LayoutDashboard className="h-4 w-4 text-dark-sage" aria-hidden="true" /> Dashboard admin
                        </Link>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem asChild className="cursor-pointer rounded-xl p-0 focus:bg-sage/10">
                      <Link to={createUrl(accountOrdersHref)} className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-blue-gray">
                        <ShoppingBag className="h-4 w-4 text-dark-sage" aria-hidden="true" /> {accountOrdersLabel}
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => void handleLogout()}
                      className="cursor-pointer gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-red-700 focus:bg-red-50 focus:text-red-800"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" /> Esci
                    </DropdownMenuItem>
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Link
                to={createUrl(accountLoginHref)}
                className="ml-1 inline-flex items-center gap-2 rounded-full border border-sage/30 bg-white px-4 py-2 text-[14px] font-semibold text-blue-gray transition hover:border-sage/50 hover:bg-sage/5"
              >
                <LogIn className="h-4 w-4 text-dark-sage" aria-hidden="true" /> Accedi
              </Link>
            ))}
            {headerItems.filter(i => i.highlight).map((item) => (
              <Link
                key={item.href}
                to={createUrl(item.href)}
                className="ml-3 inline-flex items-center text-[14px] font-medium text-white bg-sage hover:bg-dark-sage px-5 py-2 rounded-full shadow-sm hover:shadow transition-all duration-200"
                data-testid="cta-prenota-chiamata"
              >
                {item.label}
              </Link>
            ))}
          </div>

          {/* Mobile burger */}
          <div className="md:hidden flex items-center gap-1.5">
            <ShopCartLink />
            {!authLoading && (user ? (
              <button
                type="button"
                onClick={() => setIsMenuOpen(true)}
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-sage/25 px-3 text-sm font-semibold text-blue-gray"
                aria-label="Apri la tua area personale"
              >
                <UserRound className="h-4 w-4 text-dark-sage" aria-hidden="true" />
                <span className="hidden min-[390px]:inline">Account</span>
              </button>
            ) : (
              <Link
                to={createUrl(accountLoginHref)}
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-sage/30 px-3 text-sm font-semibold text-blue-gray"
              >
                <LogIn className="h-4 w-4 text-dark-sage" aria-hidden="true" /> Accedi
              </Link>
            ))}
            <button
              onClick={() => setIsMenuOpen(!isMenuOpen)}
              className="text-blue-gray p-2 -mr-2"
              aria-label={isMenuOpen ? 'Chiudi menu' : 'Apri menu'}
            >
              {isMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile menu */}
      <div className={`${isMenuOpen ? 'block' : 'hidden'} md:hidden bg-white/95 backdrop-blur-xl border-t border-sage/10 shadow-lg fixed left-0 right-0 top-16 max-h-[calc(100vh-4rem)] overflow-y-auto overscroll-contain`}>
        <div className="px-4 pt-4 pb-6 space-y-1">
          {mobileItems.filter(i => !i.highlight).map((item) => {
            const className = "flex items-center gap-3 px-4 py-3 text-base font-medium text-blue-gray rounded-xl hover:text-sage hover:bg-sage/5 transition-colors duration-200";
            const content = (
              <>
                {item.icon && <item.icon className="h-5 w-5 text-sage/70" />}
                {item.label}
              </>
            );

            const link = item.href.includes('#') ? (
              <a
                href={createUrl(item.href)}
                onClick={() => setIsMenuOpen(false)}
                className={className}
              >
                {content}
              </a>
            ) : (
              <Link
                to={createUrl(item.href)}
                onClick={() => setIsMenuOpen(false)}
                className={className}
              >
                {content}
              </Link>
            );

            return (
              <Fragment key={item.href}>
                {link}
                {item.href === '/blog' && shopItems.length > 0 && (
                  <>
                    <button
                      type="button"
                      aria-expanded={isShopMenuOpen}
                      aria-controls={shopContentId}
                      data-testid="mobile-shop-menu-trigger"
                      onClick={() => setIsShopMenuOpen((open) => !open)}
                      className="flex w-full items-center justify-between rounded-xl px-4 py-3 text-left text-base font-medium text-blue-gray transition-colors duration-200 hover:bg-sage/5 hover:text-sage"
                    >
                      <span className="flex items-center gap-3">
                        <ShoppingBag className="h-5 w-5 text-sage/70" aria-hidden="true" />
                        Shop online
                      </span>
                      <ChevronDown className={`h-5 w-5 text-sage transition-transform duration-200 ${isShopMenuOpen ? 'rotate-180' : ''}`} />
                    </button>
                    <div
                      id={shopContentId}
                      data-testid="mobile-shop-content"
                      hidden={!isShopMenuOpen}
                      className="px-2 pb-2"
                    >
                      <div className="mt-1 rounded-2xl bg-off-white/80 p-2">
                        {shopItems.map((shopItem) => {
                          const Icon = shopItem.icon;
                          return (
                            <Link
                              key={shopItem.href}
                              to={createUrl(shopItem.href)}
                              onClick={() => {
                                setIsShopMenuOpen(false);
                                setIsMenuOpen(false);
                              }}
                              className="flex items-start gap-3 rounded-xl px-3 py-2.5 text-blue-gray transition-colors hover:bg-white hover:text-sage"
                            >
                              {Icon && <Icon className="mt-0.5 h-4 w-4 flex-none text-sage" />}
                              <span>
                                <span className="block text-sm font-semibold">{shopItem.label}</span>
                                <span className="mt-0.5 block text-xs leading-relaxed text-blue-gray/50">{shopItem.description}</span>
                              </span>
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}
              </Fragment>
            );
          })}
          <button
            type="button"
            aria-expanded={isDiscoverOpen}
            aria-controls={discoverContentId}
            onClick={() => setIsDiscoverOpen((open) => !open)}
            className="flex w-full items-center justify-between rounded-xl px-4 py-3 text-left text-base font-medium text-blue-gray transition-colors duration-200 hover:bg-sage/5 hover:text-sage"
          >
            <span className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="flex h-5 w-5 items-center justify-center rounded-full bg-sage/15 text-xs font-semibold text-dark-sage"
              >
                +
              </span>
              Scopri Image Studio
            </span>
            <ChevronDown className={`h-5 w-5 text-sage transition-transform duration-200 ${isDiscoverOpen ? 'rotate-180' : ''}`} />
          </button>
          <div
            id={discoverContentId}
            data-testid="mobile-discover-content"
            hidden={!isDiscoverOpen}
            className="px-2 pb-2"
          >
            <div className="mt-1 space-y-3 rounded-2xl bg-off-white/80 p-3">
              {discoverGroups.map((group) => (
                <div key={group.label}>
                  <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-terracotta">{group.label}</p>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <Link
                        key={item.href}
                        to={createUrl(item.href)}
                        onClick={() => {
                          setIsDiscoverOpen(false);
                          setIsMenuOpen(false);
                        }}
                        className="flex items-start gap-3 rounded-xl px-3 py-2.5 text-blue-gray transition-colors hover:bg-white hover:text-sage"
                      >
                        {Icon && <Icon className="mt-0.5 h-4 w-4 flex-none text-sage" />}
                        <span>
                          <span className="block text-sm font-semibold">{item.label}</span>
                          <span className="mt-0.5 block text-xs leading-relaxed text-blue-gray/50">{item.description}</span>
                        </span>
                      </Link>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          {!authLoading && (
            user ? (
              <div className="mt-4 rounded-2xl border border-sage/20 bg-off-white/70 p-3">
                <div className="px-2 pb-3">
                  <p className="text-xs font-semibold uppercase tracking-[0.15em] text-terracotta">Area personale</p>
                  <p className="mt-1 truncate text-sm font-semibold text-blue-gray">{accountName}</p>
                  <p className="mt-0.5 truncate text-xs text-blue-gray/50">{user.email}</p>
                </div>
                {isAdmin && (
                  <Link
                    to={createUrl('/admin/dashboard')}
                    onClick={() => setIsMenuOpen(false)}
                    data-testid="mobile-account-admin-dashboard"
                    className="mb-1 flex items-center gap-3 rounded-xl bg-white px-3 py-3 text-sm font-semibold text-blue-gray"
                  >
                    <LayoutDashboard className="h-4 w-4 text-dark-sage" aria-hidden="true" /> Dashboard admin
                  </Link>
                )}
                <Link
                  to={createUrl(accountOrdersHref)}
                  onClick={() => setIsMenuOpen(false)}
                  className="flex items-center gap-3 rounded-xl bg-white px-3 py-3 text-sm font-semibold text-blue-gray"
                >
                  <ShoppingBag className="h-4 w-4 text-dark-sage" aria-hidden="true" /> {accountOrdersLabel}
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setIsMenuOpen(false);
                    void handleLogout();
                  }}
                  className="mt-1 flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-semibold text-red-700 hover:bg-red-50"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" /> Esci dall’account
                </button>
              </div>
            ) : (
              <Link
                to={createUrl(accountLoginHref)}
                onClick={() => setIsMenuOpen(false)}
                className="mt-4 flex items-center justify-center gap-2 rounded-full border border-sage/30 bg-sage/5 px-4 py-3 text-base font-semibold text-blue-gray"
              >
                <LogIn className="h-5 w-5 text-dark-sage" aria-hidden="true" /> Accedi o registrati
              </Link>
            )
          )}
          {mobileItems.filter(i => i.highlight).map((item) => (
            <Link
              key={item.href}
              to={createUrl(item.href)}
              onClick={() => setIsMenuOpen(false)}
              className="mt-3 flex items-center justify-center gap-2 px-4 py-3 text-base font-medium text-white bg-sage hover:bg-dark-sage rounded-full shadow-sm transition-all duration-200"
              data-testid="cta-prenota-chiamata-mobile"
            >
              {item.icon && <item.icon className="h-5 w-5" />}
              {item.label}
            </Link>
          ))}
        </div>
      </div>
    </nav>
  );
}
