import type { Booking, Product } from "@shared/booking-types";
import { getBookingProductSummary } from "@/lib/upcoming-booking";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Calendar, Eye, Package } from "lucide-react";

type ProductSummaryBooking = Parameters<typeof getBookingProductSummary>[0];
type ProductSummaryOrderItem = NonNullable<Parameters<typeof getBookingProductSummary>[1]>[number];
type ProductSummaryCatalogItem = NonNullable<Parameters<typeof getBookingProductSummary>[2]>[number];

type UpcomingShootingBooking = ProductSummaryBooking &
  Pick<Booking, "id" | "campaignId" | "cliente" | "dataShootingInizio" | "dataShootingFine">;

interface UpcomingShootingSummaryProps {
  booking: UpcomingShootingBooking;
  orderProducts: readonly ProductSummaryOrderItem[];
  products: readonly (Product | ProductSummaryCatalogItem)[];
  campaignName: string;
  dateLabel: string;
  timeLabel: string;
  onOpen: () => void;
}

export function UpcomingShootingSummary({
  booking,
  orderProducts,
  products,
  campaignName,
  dateLabel,
  timeLabel,
  onOpen,
}: UpcomingShootingSummaryProps) {
  return (
    <Card
      data-testid="next-shooting-summary"
      className="border-l-4 border-l-green-600 bg-green-50/70 ring-1 ring-green-200"
    >
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-2">
            <Badge className="bg-green-700 text-white">PROSSIMO SHOOTING</Badge>
            <span className="text-xs text-gray-600">tra le prenotazioni visibili</span>
          </div>
          <h3 className="text-lg font-semibold text-blue-gray">
            {booking.cliente.nome} {booking.cliente.cognome}
          </h3>
          <p className="text-sm text-gray-700">{campaignName}</p>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-700">
            <Calendar className="h-4 w-4 text-sage" />
            <span>{dateLabel}</span>
            <span>{timeLabel}</span>
          </p>
          <p className="mt-2 flex items-start gap-2 text-sm text-gray-800">
            <Package className="mt-0.5 h-4 w-4 shrink-0 text-sage" />
            <span>{getBookingProductSummary(booking, orderProducts, products)}</span>
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="shrink-0 border-green-700 text-green-800 hover:bg-green-100"
          onClick={onOpen}
          data-testid="button-open-next-shooting"
        >
          <Eye className="mr-2 h-4 w-4" />
          Apri prenotazione
        </Button>
      </CardContent>
    </Card>
  );
}
