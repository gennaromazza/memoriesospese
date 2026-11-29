// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Booking } from "@shared/booking-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bookingApi = vi.hoisted(() => ({
  stop: vi.fn(),
  subscribeBookings: vi.fn(),
  subscribeBookingsForCampaigns: vi.fn(),
  updateBookingStatus: vi.fn(),
  deleteBooking: vi.fn(),
  markBookingAsViewed: vi.fn(),
  updateBooking: vi.fn(),
  getBookingById: vi.fn(),
  countRelatedEntities: vi.fn(),
  deleteBookingCascade: vi.fn(),
  updateWorkflowState: vi.fn(),
  getWorkflowStateAfterOrderCreation: vi.fn(),
  search: "?time=all",
}));

vi.mock("@/lib/bookings", () => ({
  ...bookingApi,
  getAllBookings: vi.fn(),
  getBookingsForCampaigns: vi.fn(),
}));

vi.mock("@/context/FirebaseAuthContext", () => ({
  useFirebaseAuth: () => ({ user: { uid: "studio-admin" } }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("wouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("wouter")>();
  return {
    ...actual,
    useLocation: () => ["/admin/bookings", vi.fn()],
    useSearch: () => bookingApi.search,
  };
});

vi.mock("./booking/useBookingDepositVerification", () => ({
  useBookingDepositVerification: () => ({
    lockedOrderIds: new Set<string>(),
    failedCount: 0,
    verifyingCount: 0,
    retry: vi.fn(),
  }),
}));

vi.mock("./booking/useBookingApproval", () => ({
  useBookingApproval: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("./booking/useBookingRejection", () => ({
  useBookingRejection: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("./booking/BookingDepositStatusBadge", () => ({
  BookingDepositStatusBadge: () => null,
}));

vi.mock("./booking/BookingPaymentCheckouts", () => ({
  BookingPaymentCheckouts: () => null,
}));

import BookingsManager from "./BookingsManager";
import { BOOKINGS_SCREEN_ORDERS_KEY } from "@/lib/bookings-screen-prefetch";

const campaign = { id: "natale-2026", nome: "Natale 2026", attiva: true };

function booking(
  id: string,
  name: string,
  start: Date,
  stato: Booking["stato"] = "confermata",
): Booking {
  return {
    id,
    campaignId: campaign.id,
    cliente: {
      nome: name,
      cognome: "Cliente",
      email: `${id}@example.test`,
      whatsapp: "+393331234567",
    },
    dataShootingInizio: start as never,
    dataShootingFine: new Date(start.getTime() + 60 * 60 * 1000) as never,
    note: "",
    stato,
    emailRicevutaInviata: true,
    emailConfermataInviata: true,
    createdAt: new Date() as never,
    updatedAt: new Date() as never,
  };
}

describe("BookingsManager — prossimo shooting aggiornato", () => {
  let queryClient: QueryClient;
  let originalScrollIntoView: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalScrollIntoView = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView",
    );
    vi.clearAllMocks();
    localStorage.clear();
    bookingApi.subscribeBookings.mockReturnValue(bookingApi.stop);
    bookingApi.subscribeBookingsForCampaigns.mockReturnValue(bookingApi.stop);

    queryClient = new QueryClient({
      defaultOptions: {
        queries: { enabled: false, retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(["campaigns"], [campaign]);
    queryClient.setQueryData(BOOKINGS_SCREEN_ORDERS_KEY, []);
    queryClient.setQueryData(["products", "active"], []);
    queryClient.setQueryData(["product-categories", "active"], []);
    queryClient.setQueryData(["galleries"], []);
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.unstubAllGlobals();
    if (originalScrollIntoView) {
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollIntoView",
        originalScrollIntoView,
      );
    } else {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });

  it("apre la prenotazione mostrata nella scheda anche quando è in un'altra pagina", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });

    render(
      <QueryClientProvider client={queryClient}>
        <BookingsManager />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
    });
    const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
      rows: Booking[],
      fromCache: boolean,
    ) => void;
    const now = Date.now();
    const earliest = booking(
      "earliest",
      "Prossima",
      new Date(now + 24 * 60 * 60 * 1000),
    );
    const laterBookings = Array.from({ length: 5 }, (_, index) =>
      booking(
        `later-${index}`,
        `Successiva ${index}`,
        new Date(now + (index + 3) * 24 * 60 * 60 * 1000),
      ),
    );

    act(() => onRows([earliest, ...laterBookings], false));
    await screen.findByTestId("next-shooting-summary");
    fireEvent.click(screen.getByRole("button", { name: "Meno recenti prima" }));

    await waitFor(() => {
      expect(screen.queryByTestId("booking-card-earliest")).toBeNull();
    });
    fireEvent.click(screen.getByTestId("button-open-next-shooting"));

    await waitFor(() => {
      expect(screen.getByTestId("booking-card-earliest")).toBeTruthy();
    });
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "center",
    });
  });

  it("mostra l'avviso se il filtro esclude la prenotazione prima del focus", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    queryClient.setQueryData(["campaigns"], [
      campaign,
      { id: "pasqua-2027", nome: "Pasqua 2027", attiva: true },
    ]);

    render(
      <QueryClientProvider client={queryClient}>
        <BookingsManager />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
    });
    const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
      rows: Booking[],
      fromCache: boolean,
    ) => void;
    const target = booking(
      "filtered-target",
      "Prenotazione da aprire",
      new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    );
    act(() => onRows([target], false));
    await screen.findByTestId("next-shooting-summary");

    fireEvent.click(screen.getByTestId("button-open-next-shooting"));
    fireEvent.keyDown(screen.getByTestId("select-time-filter"), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Impegni Passati" }));

    expect((await screen.findByTestId("next-shooting-notice")).textContent)
      .toContain("La prenotazione non è più visibile con i filtri attuali");
    expect(screen.queryByTestId("booking-card-filtered-target")).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalledWith({
      behavior: "smooth",
      block: "center",
    });
  });

  it("aggiorna la scheda dopo una nuova prenotazione e ignora annullate, completate e passate", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <BookingsManager />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
    });
    const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
      rows: Booking[],
      fromCache: boolean,
    ) => void;
    const now = Date.now();
    const later = booking("later", "Prenotazione", new Date(now + 3 * 60 * 60 * 1000));
    const first = booking("first", "Nuova", new Date(now + 60 * 60 * 1000));

    act(() => onRows([later], false));
    expect((await screen.findByTestId("next-shooting-summary")).textContent)
      .toContain("Prenotazione Cliente");

    act(() => onRows([later, first], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Nuova Cliente");
    });

    const cancelledFirst = { ...first, stato: "annullata" as const };
    act(() => onRows([cancelledFirst, later], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Prenotazione Cliente");
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .not.toContain("Nuova Cliente");
    });

    const completedFirst = { ...first, stato: "completata" as const };
    act(() => onRows([completedFirst, later], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Prenotazione Cliente");
    });

    const past = booking("past", "Passata", new Date(now - 2 * 60 * 60 * 1000));
    act(() => onRows([past, later], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Prenotazione Cliente");
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .not.toContain("Passata Cliente");
    });
  });

  it.each(["annullata", "completata"] as const)(
    "nasconde l'ultimo shooting futuro %s e avvisa se restano prenotazioni passate",
    async (stato) => {
      render(
        <QueryClientProvider client={queryClient}>
          <BookingsManager />
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
      });
      const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
        rows: Booking[],
        fromCache: boolean,
      ) => void;
      const now = Date.now();
      const future = booking(
        "last-future",
        "Ultimo shooting",
        new Date(now + 3 * 60 * 60 * 1000),
      );
      const past = booking(
        "remaining-past",
        "Shooting passato",
        new Date(now - 2 * 60 * 60 * 1000),
      );

      act(() => onRows([future, past], false));
      await screen.findByTestId("next-shooting-summary");
      expect(screen.queryByTestId("no-upcoming-shooting")).toBeNull();

      const focusedControl = screen.getByRole("button", { name: "Meno recenti prima" });
      focusedControl.focus();
      act(() => onRows([{ ...future, stato }, past], false));
      await waitFor(() => {
        expect(screen.queryByTestId("next-shooting-summary")).toBeNull();
        expect(screen.getByTestId("no-upcoming-shooting").textContent)
          .toContain("Nessun appuntamento futuro visibile");
      });
      const statusMessage = screen.getByTestId("no-upcoming-shooting");
      expect(statusMessage.getAttribute("role")).toBe("status");
      expect(statusMessage.getAttribute("aria-live")).toBe("polite");
      expect(statusMessage.getAttribute("aria-atomic")).toBe("true");
      expect(document.activeElement).toBe(focusedControl);
      expect(screen.getByTestId("booking-card-remaining-past")).toBeTruthy();

      act(() => onRows([{ ...future, stato }, past], false));
      expect(screen.getByTestId("no-upcoming-shooting")).toBe(statusMessage);
      expect(document.activeElement).toBe(focusedControl);
    },
  );

  it("ripristina il riepilogo quando arriva una prenotazione futura dopo sole prenotazioni passate", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <BookingsManager />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
    });
    const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
      rows: Booking[],
      fromCache: boolean,
    ) => void;
    const now = Date.now();
    const past = booking(
      "existing-past",
      "Shooting già passato",
      new Date(now - 2 * 60 * 60 * 1000),
    );
    const future = booking(
      "new-future",
      "Nuovo shooting",
      new Date(now + 3 * 60 * 60 * 1000),
    );

    act(() => onRows([past], false));
    await waitFor(() => {
      expect(screen.queryByTestId("next-shooting-summary")).toBeNull();
      expect(screen.getByTestId("no-upcoming-shooting").textContent)
        .toContain("Nessun appuntamento futuro visibile");
    });

    act(() => onRows([past, future], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Nuovo shooting Cliente");
      expect(screen.queryByTestId("no-upcoming-shooting")).toBeNull();
    });
  });

  it("mantiene lo stato vuoto standard quando non resta alcuna prenotazione", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <BookingsManager />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
    });
    const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
      rows: Booking[],
      fromCache: boolean,
    ) => void;
    const future = booking(
      "removed-future",
      "Shooting rimosso",
      new Date(Date.now() + 3 * 60 * 60 * 1000),
    );

    act(() => onRows([future], false));
    await screen.findByTestId("next-shooting-summary");

    act(() => onRows([], false));
    await waitFor(() => {
      expect(screen.getByText("Nessuna prenotazione trovata")).toBeTruthy();
    });
    expect(screen.queryByTestId("next-shooting-summary")).toBeNull();
    expect(screen.queryByTestId("no-upcoming-shooting")).toBeNull();
  });

  it("riordina la scheda quando una prenotazione viene spostata oltre la successiva o al passato", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <BookingsManager />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(bookingApi.subscribeBookingsForCampaigns).toHaveBeenCalledTimes(1);
    });
    const onRows = bookingApi.subscribeBookingsForCampaigns.mock.calls[0][1] as (
      rows: Booking[],
      fromCache: boolean,
    ) => void;
    const now = Date.now();
    const closest = booking(
      "closest",
      "Shooting inizialmente più vicino",
      new Date(now + 60 * 60 * 1000),
    );
    const next = booking(
      "next",
      "Shooting successivo",
      new Date(now + 3 * 60 * 60 * 1000),
    );

    act(() => onRows([closest, next], false));
    expect((await screen.findByTestId("next-shooting-summary")).textContent)
      .toContain("Shooting inizialmente più vicino Cliente");

    const movedAfterNext = {
      ...closest,
      dataShootingInizio: new Date(now + 5 * 60 * 60 * 1000) as never,
      dataShootingFine: new Date(now + 6 * 60 * 60 * 1000) as never,
    };
    act(() => onRows([movedAfterNext, next], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Shooting successivo Cliente");
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .not.toContain("Shooting inizialmente più vicino Cliente");
    });

    const movedToPast = {
      ...movedAfterNext,
      dataShootingInizio: new Date(now - 2 * 60 * 60 * 1000) as never,
      dataShootingFine: new Date(now - 60 * 60 * 1000) as never,
    };
    act(() => onRows([movedToPast, next], false));
    await waitFor(() => {
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .toContain("Shooting successivo Cliente");
      expect(screen.getByTestId("next-shooting-summary").textContent)
        .not.toContain("Shooting inizialmente più vicino Cliente");
    });
  });
});
