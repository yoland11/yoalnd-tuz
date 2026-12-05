/**
 * «تقرير المركبات»: every vehicle's trips, expenses, net and partner split for a
 * range of months, plus the fleet totals.
 *
 * Pure arithmetic in integer fils over the same rows each vehicle's own page reads
 * (its financial report). It never reads or writes money. Rules kept identical to
 * the vehicle page and the partner split:
 * - income = the transport fee of each trip by its event date; a booking whose fee
 *   is split over several vehicles without a per-trip fee is counted as a trip but
 *   adds no income (it is reported as unallocated);
 * - expenses = executed expenses net of executed reversals; requests still waiting
 *   for approval are listed but never counted;
 * - a month's partner share = that month's net times the partner percentage in
 *   force that month (losses are shared the same way); the company keeps the rest.
 */
import { buildPartnerMonths, fromFils, isMonth, monthOf, monthRange, termForMonth, toFils, type PartnerTerm } from "./vehicle-partner-share";

export type FleetTripInput = {
  source: "kosha" | "service" | "trip";
  bookingId: number;
  bookingNo: string;
  customerName: string | null;
  eventDate: string | null;
  transportationFee: number | null;
  driverName: string | null;
  operations?: Array<{ driverName: string | null }>;
};

export type FleetExpenseInput = {
  id: number;
  date: string;
  expenseType: string;
  expenseTypeLabel: string;
  amount: number;
  /** Executed amount net of executed reversals; 0 for anything not executed. */
  effectiveAmount: number;
  status: string;
  description: string | null;
  bookingNo: string | null;
};

export type FleetVehicleInput = {
  vehicle: { id: number; name: string; plateNumber: string | null; status: string; isActive: boolean };
  trips: readonly FleetTripInput[];
  expenses: readonly FleetExpenseInput[];
  /** Null when the vehicle never had a partner. `payouts` are per month, as the partner account settles them. */
  partner: null | { terms: readonly PartnerTerm[]; payouts: ReadonlyArray<{ month: string; paid: number; pending: number }> };
};

export type FleetPartnerSummary = {
  name: string;
  phone: string | null;
  /** Percentage in force in the latest month of the range that had a partner. */
  shareBasisPoints: number;
  /** True when the partner or the percentage changed inside the range. */
  changed: boolean;
  share: number;
  paid: number;
  pending: number;
  /** share - paid - pending; negative when more was paid than earned in these months. */
  remaining: number;
};

export type FleetVehicleRow = {
  id: number;
  name: string;
  plateNumber: string | null;
  status: string;
  isActive: boolean;
  tripCount: number;
  unallocatedTrips: number;
  income: number;
  expenses: number;
  pendingExpenses: number;
  net: number;
  partner: FleetPartnerSummary | null;
  companyShare: number;
};

export type FleetMonthRow = { month: string; tripCount: number; income: number; expenses: number; net: number; partnerShare: number; companyShare: number };
export type FleetCategoryRow = { type: string; label: string; amount: number; count: number };
export type FleetDriverRow = { name: string; tripCount: number; vehicles: string[] };
export type FleetTripRow = { date: string | null; vehicleId: number; vehicleName: string; number: string; customer: string; driver: string | null; fee: number | null; source: FleetTripInput["source"]; bookingId: number; tripCount: number };
export type FleetExpenseRow = { date: string; vehicleId: number; vehicleName: string; type: string; description: string | null; bookingNo: string | null; amount: number; counted: boolean; status: string };

export type FleetReport = {
  from: string;
  to: string;
  months: string[];
  totals: {
    vehicleCount: number;
    tripCount: number;
    unallocatedTrips: number;
    income: number;
    expenses: number;
    pendingExpenses: number;
    net: number;
    partnerShare: number;
    partnerPaid: number;
    partnerPending: number;
    partnerRemaining: number;
    companyShare: number;
  };
  vehicles: FleetVehicleRow[];
  monthly: FleetMonthRow[];
  categories: FleetCategoryRow[];
  drivers: FleetDriverRow[];
  trips: FleetTripRow[];
  expenses: FleetExpenseRow[];
};

export class FleetReportError extends Error {
  constructor(message: string, public status = 422) { super(message); this.name = "FleetReportError"; }
}

/** The longest range one report may cover. */
export const FLEET_REPORT_MAX_MONTHS = 24;

/** Short Arabic count with number agreement: «سيارة واحدة» → «1 سيارة», «سيارتان», «3 سيارات», «12 سيارة». */
export function arabicCount(count: number, one: string, two: string, few: string) {
  if (count === 2) return two;
  const lastTwo = Math.abs(count) % 100;
  return `${count} ${lastTwo >= 3 && lastTwo <= 10 ? few : one}`;
}
export const vehiclesCount = (count: number) => arabicCount(count, "سيارة", "سيارتان", "سيارات");
export const tripsCount = (count: number) => arabicCount(count, "رحلة", "رحلتان", "رحلات");
export const groupFeeBookingsCount = (count: number) => arabicCount(count, "حجز", "حجزان", "حجوزات");
export const pendingExpensesCount = (count: number) => arabicCount(count, "مصروف", "مصروفان", "مصاريف");

const EXECUTED = new Set(["executed", "partially_reversed", "reversed"]);
const NO_DRIVER = "بدون سائق";

/** Validates "YYYY-MM" .. "YYYY-MM" and returns every month in it. */
export function fleetReportMonths(from: string, to: string): string[] {
  if (!isMonth(from) || !isMonth(to)) throw new FleetReportError("اختر الشهر بصيغة صحيحة");
  if (from > to) throw new FleetReportError("شهر البداية بعد شهر النهاية");
  const count = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1;
  if (count > FLEET_REPORT_MAX_MONTHS) throw new FleetReportError(`أقصى فترة للتقرير ${FLEET_REPORT_MAX_MONTHS} شهراً`);
  return monthRange(from, to, FLEET_REPORT_MAX_MONTHS);
}

const tripCountOf = (trip: FleetTripInput) => Math.max(1, trip.operations?.length ?? 1);

export function buildFleetReport(input: { from: string; to: string; vehicles: readonly FleetVehicleInput[] }): FleetReport {
  const months = fleetReportMonths(input.from, input.to);
  const inRange = new Set(months);
  const monthly = new Map(months.map((month) => [month, { tripCount: 0, income: 0, expenses: 0, partnerShare: 0 }]));
  const categories = new Map<string, { label: string; amount: number; count: number }>();
  const drivers = new Map<string, { tripCount: number; vehicles: Set<string> }>();
  const trips: FleetTripRow[] = [];
  const expenses: FleetExpenseRow[] = [];
  const vehicles: FleetVehicleRow[] = [];
  const totals = { tripCount: 0, unallocatedTrips: 0, income: 0, expenses: 0, pendingExpenses: 0, partnerShare: 0, partnerPaid: 0, partnerPending: 0 };

  for (const { vehicle, trips: vehicleTrips, expenses: vehicleExpenses, partner } of input.vehicles) {
    let tripCount = 0, unallocatedTrips = 0, income = 0, spent = 0, pendingExpenses = 0;
    for (const trip of vehicleTrips) {
      const count = tripCountOf(trip);
      tripCount += count;
      if (trip.transportationFee == null) unallocatedTrips += 1;
      else income += toFils(trip.transportationFee);
      const bucket = monthly.get(monthOf(trip.eventDate) ?? "");
      if (bucket) { bucket.tripCount += count; if (trip.transportationFee != null) bucket.income += toFils(trip.transportationFee); }
      const names = trip.operations?.length ? trip.operations.map((operation) => operation.driverName) : [trip.driverName];
      for (const name of names) {
        const key = name?.trim() || NO_DRIVER;
        const driver = drivers.get(key) ?? { tripCount: 0, vehicles: new Set<string>() };
        driver.tripCount += 1;
        driver.vehicles.add(vehicle.name);
        drivers.set(key, driver);
      }
      trips.push({ date: trip.eventDate, vehicleId: vehicle.id, vehicleName: vehicle.name, number: trip.bookingNo, customer: trip.customerName ?? "", driver: trip.driverName, fee: trip.transportationFee, source: trip.source, bookingId: trip.bookingId, tripCount: count });
    }
    for (const expense of vehicleExpenses) {
      const counted = EXECUTED.has(expense.status);
      if (counted) {
        const amount = toFils(expense.effectiveAmount);
        spent += amount;
        const bucket = monthly.get(monthOf(expense.date) ?? "");
        if (bucket) bucket.expenses += amount;
        const category = categories.get(expense.expenseType) ?? { label: expense.expenseTypeLabel, amount: 0, count: 0 };
        category.amount += amount;
        category.count += 1;
        categories.set(expense.expenseType, category);
      } else if (expense.status === "pending") pendingExpenses += 1;
      expenses.push({ date: expense.date, vehicleId: vehicle.id, vehicleName: vehicle.name, type: expense.expenseTypeLabel, description: expense.description, bookingNo: expense.bookingNo, amount: counted ? expense.effectiveAmount : expense.amount, counted, status: expense.status });
    }

    let partnerSummary: FleetPartnerSummary | null = null;
    let partnerShare = 0;
    if (partner?.terms.length) {
      // Same per-month rule as the partner account; months before the first term have no partner.
      const shares = buildPartnerMonths({
        terms: partner.terms,
        trips: vehicleTrips.map((trip) => ({ eventDate: trip.eventDate, fee: trip.transportationFee, count: trip.operations?.length })),
        expenses: vehicleExpenses.map((expense) => ({ date: expense.date, amount: expense.effectiveAmount, status: expense.status })),
        throughMonth: input.to,
      }).filter((month) => inRange.has(month.month));
      const withPartner = shares.filter((month) => month.shareBasisPoints > 0);
      if (withPartner.length) {
        let paid = 0, pending = 0;
        for (const month of shares) {
          const share = toFils(month.partnerShare);
          partnerShare += share;
          const bucket = monthly.get(month.month);
          if (bucket) bucket.partnerShare += share;
        }
        for (const payout of partner.payouts) {
          if (!inRange.has(payout.month)) continue;
          paid += toFils(payout.paid);
          pending += toFils(payout.pending);
        }
        const latest = withPartner[withPartner.length - 1];
        const term = termForMonth(partner.terms, latest.month);
        const distinct = new Set(withPartner.map((month) => `${month.partnerName}|${month.shareBasisPoints}`));
        partnerSummary = {
          name: latest.partnerName ?? term?.partnerName ?? "",
          phone: term?.partnerPhone ?? null,
          shareBasisPoints: latest.shareBasisPoints,
          // Changed partner or percentage, or a partner for only part of the range.
          changed: distinct.size > 1 || withPartner.length < months.length,
          share: fromFils(partnerShare),
          paid: fromFils(paid),
          pending: fromFils(pending),
          remaining: fromFils(partnerShare - paid - pending),
        };
        totals.partnerPaid += paid;
        totals.partnerPending += pending;
      }
    }

    const net = income - spent;
    const active = vehicle.isActive && vehicle.status !== "inactive";
    // A stopped vehicle with nothing in these months is left out; everything else shows, zeros included.
    if (!active && !vehicleTrips.length && !vehicleExpenses.length && !partnerSummary) continue;
    vehicles.push({
      id: vehicle.id, name: vehicle.name, plateNumber: vehicle.plateNumber, status: vehicle.status, isActive: vehicle.isActive,
      tripCount, unallocatedTrips, income: fromFils(income), expenses: fromFils(spent), pendingExpenses, net: fromFils(net),
      partner: partnerSummary, companyShare: fromFils(net - partnerShare),
    });
    totals.tripCount += tripCount;
    totals.unallocatedTrips += unallocatedTrips;
    totals.income += income;
    totals.expenses += spent;
    totals.pendingExpenses += pendingExpenses;
    totals.partnerShare += partnerShare;
  }

  const net = totals.income - totals.expenses;
  const byDateDesc = (a: string | null, b: string | null) => String(b ?? "").localeCompare(String(a ?? ""));
  return {
    from: input.from,
    to: input.to,
    months,
    totals: {
      vehicleCount: vehicles.length,
      tripCount: totals.tripCount,
      unallocatedTrips: totals.unallocatedTrips,
      income: fromFils(totals.income),
      expenses: fromFils(totals.expenses),
      pendingExpenses: totals.pendingExpenses,
      net: fromFils(net),
      partnerShare: fromFils(totals.partnerShare),
      partnerPaid: fromFils(totals.partnerPaid),
      partnerPending: fromFils(totals.partnerPending),
      partnerRemaining: fromFils(totals.partnerShare - totals.partnerPaid - totals.partnerPending),
      companyShare: fromFils(net - totals.partnerShare),
    },
    vehicles,
    monthly: months.map((month) => {
      const row = monthly.get(month)!;
      const monthNet = row.income - row.expenses;
      return { month, tripCount: row.tripCount, income: fromFils(row.income), expenses: fromFils(row.expenses), net: fromFils(monthNet), partnerShare: fromFils(row.partnerShare), companyShare: fromFils(monthNet - row.partnerShare) };
    }),
    categories: [...categories.entries()]
      .map(([type, row]) => ({ type, label: row.label, amount: fromFils(row.amount), count: row.count }))
      .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, "ar")),
    drivers: [...drivers.entries()]
      .map(([name, row]) => ({ name, tripCount: row.tripCount, vehicles: [...row.vehicles] }))
      .sort((a, b) => Number(a.name === NO_DRIVER) - Number(b.name === NO_DRIVER) || b.tripCount - a.tripCount || a.name.localeCompare(b.name, "ar")),
    trips: trips.sort((a, b) => byDateDesc(a.date, b.date) || a.vehicleName.localeCompare(b.vehicleName, "ar") || b.bookingId - a.bookingId),
    expenses: expenses.sort((a, b) => byDateDesc(a.date, b.date) || a.vehicleName.localeCompare(b.vehicleName, "ar")),
  };
}

/** The months to show: empty months before the first and after the last month with
 * trips or expenses are left out (a year view of a young fleet is mostly empty);
 * empty months in between stay so the sequence reads without gaps. */
export function activeMonths(months: readonly FleetMonthRow[]): FleetMonthRow[] {
  const busy = (row: FleetMonthRow) => row.tripCount > 0 || row.income !== 0 || row.expenses !== 0;
  const first = months.findIndex(busy);
  if (first < 0) return [];
  let last = months.length - 1;
  while (last > first && !busy(months[last])) last -= 1;
  return months.slice(first, last + 1);
}
