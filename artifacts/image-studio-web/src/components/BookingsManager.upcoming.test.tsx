// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
    useSearch: () => "",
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

  beforeEach(() => {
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
});
