import type { Prisma } from '@prisma/client';
import { billSelect, loadBill } from './appointment-bill-loader';

// The customer record (plan §4) reads bills through the one appointment-bill
// loader (appointment-bill-loader.ts); computeBill stays the only place the
// numbers are added up.
export const appointmentBillSelect = billSelect;

export type AppointmentBillRow = Prisma.AppointmentGetPayload<{ select: typeof appointmentBillSelect }>;

export const billFromAppointment = (row: AppointmentBillRow) => loadBill(row);
