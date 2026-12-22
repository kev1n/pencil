// How pressing a class's seat count is, in words and a tone. Shared by the
// extension's Paper.nu panel and the apps, so both say the same thing.
import type { SeatsNotesSuccess } from "./types";

export type SeatTone = "open" | "filling" | "last" | "full" | "old";

export type SeatUrgency = {
  tone: SeatTone;
  // "3 seats left", "Full · 12 on the waitlist".
  headline: string;
  // "97 of 100 enrolled", when CAESAR gives both numbers.
  detail: string | null;
  // Share of the class that is taken, 0 to 1, for a meter.
  filled: number;
  // "3 days ago" on a count that is no longer fresh. Seats change by the
  // minute, so such a count has the tone "old" however many it says are left.
  age: string | null;
};

const FRESH_MS = 60_000;
export function isFreshSeatCount(checkedAt: number): boolean {
  return Date.now() - checkedAt < FRESH_MS;
}

export function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function count(text: string | null): number | null {
  if (text === null || text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export type SeatCounts = { open: number; capacity: number | null; taken: number | null; waiting: number };

// Null when CAESAR gave no usable seat numbers. In a cross-listed class either
// the section's own seats or the shared room runs out first; the count is of
// whichever has less left.
export function seatCounts(details: SeatsNotesSuccess): SeatCounts | null {
  const capacity = count(details.classCapacity);
  const taken = count(details.enrollmentTotal);
  const open = count(details.availableSeats) ?? (capacity !== null && taken !== null ? capacity - taken : null);
  const own = details.ownSeats;
  if (own && (open === null || own.available < open)) {
    return { open: own.available, capacity: own.capacity, taken: own.enrolled, waiting: own.waitlist ?? 0 };
  }
  return open === null ? null : { open, capacity, taken, waiting: count(details.waitListTotal) ?? 0 };
}

// `checkedAt` is when CAESAR gave the numbers.
export function seatUrgency(details: SeatsNotesSuccess, checkedAt?: number | null): SeatUrgency | null {
  const counts = seatCounts(details);
  if (!counts) return null;
  const seats = urgencyOf(counts);
  const old = checkedAt != null && !isFreshSeatCount(checkedAt);
  return { ...seats, tone: old ? "old" : seats.tone, age: old ? ago(checkedAt) : null };
}

function urgencyOf({ open, capacity, taken, waiting }: SeatCounts): Omit<SeatUrgency, "age"> {
  const share = capacity && capacity > 0 ? Math.max(0, open) / capacity : null;
  const filled = share === null ? (open > 0 ? 0 : 1) : 1 - share;
  const detail = capacity !== null && taken !== null ? `${taken} of ${capacity} enrolled` : null;
  const seats = (n: number) => `${n} ${n === 1 ? "seat" : "seats"}`;

  if (open <= 0) {
    return { tone: "full", headline: waiting > 0 ? `Full · ${waiting} on the waitlist` : "Full", detail, filled: 1 };
  }
  if (open <= 5 || (share !== null && share <= 0.1)) {
    return { tone: "last", headline: `${seats(open)} left`, detail, filled };
  }
  if (share !== null && share <= 0.25) {
    return { tone: "filling", headline: `${seats(open)} left, filling up`, detail, filled };
  }
  return { tone: "open", headline: `${seats(open)} open`, detail, filled };
}

// "1 units" from CAESAR reads as "1 unit".
export function tidyUnits(units: string | undefined): string | undefined {
  return units?.replace(/^1(\.0+)? units$/i, "1 unit");
}
