import type { Prisma } from '@prisma/client';
import { billSelect, loadBillInput } from './appointment-bill-loader';

// Admin → Today (plan §2) reads bills through the one appointment-bill loader
// (appointment-bill-loader.ts), so the Today page, the booking dialog, My
// Bookings and the customer record can never disagree on what was paid.
// These names stay for the Today page and the stats.
export { DEPOSIT_TAKEN_STATUSES, isDepositTaken } from './appointment-bill-loader';

export const todayBillSelect = billSelect;

export type TodayBillRow = Prisma.AppointmentGetPayload<{ select: typeof todayBillSelect }>;

export const todayBillInput = (row: TodayBillRow) => loadBillInput(row);
