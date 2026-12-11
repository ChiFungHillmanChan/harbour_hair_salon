import type { Prisma } from '@prisma/client';
import { toPence } from './money';

// An NHS/student option priced at or above the standard option it pairs with
// (owner 2026-12-11). Admin → Services & Pricing WARNS about it and never
// blocks saving: staff edit prices themselves. A tier customer is protected
// either way — they pay the cheaper of the NHS price and the standard price
// less their tier discount (tier-quote.ts priceForTier) — but every other
// customer choosing the NHS/student option would pay as much or more, which is
// almost certainly a typing slip. Pairs are matched as tier-quote.ts
// standardPairPence matches them: the same menu item (offeringId) and hair
// length, both open for new bookings. Pure except nhsPriceProblemsForService.

export type PairableOption = {
  id: string;
  offeringId: string | null;
  hairLength: string | null;
  priceType: string;
  pricePence: number;
  isBookable: boolean;
};

export type NhsPriceProblem = { nhsId: string; standardId: string; nhsPence: number; standardPence: number };

/** Every bookable NHS/student option whose price is not below its bookable standard pair's, in the order given. */
export function nhsPricesNotBelowStandard(options: readonly PairableOption[]): NhsPriceProblem[] {
  const problems: NhsPriceProblem[] = [];
  for (const nhs of options) {
    if (nhs.priceType !== 'NHS' || !nhs.offeringId || !nhs.isBookable) continue;
    // The first by id, as standardPairPence's query orders them.
    const standard = options
      .filter((row) => row.priceType === 'STANDARD' && row.isBookable && row.offeringId === nhs.offeringId && row.hairLength === nhs.hairLength)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
    if (standard && nhs.pricePence >= standard.pricePence) {
      problems.push({ nhsId: nhs.id, standardId: standard.id, nhsPence: nhs.pricePence, standardPence: standard.pricePence });
    }
  }
  return problems;
}

/** The problems that involve this service, as the NHS option or as its standard pair. */
export function nhsPriceProblemsFor(serviceId: string, problems: readonly NhsPriceProblem[]): NhsPriceProblem[] {
  return problems.filter((problem) => problem.nhsId === serviceId || problem.standardId === serviceId);
}

/** Read the service's menu item and check it (Admin → Services edit page and save). No menu item: nothing to pair. */
export async function nhsPriceProblemsForService(
  db: Pick<Prisma.TransactionClient, 'service'>,
  service: { id: string; offeringId: string | null },
): Promise<NhsPriceProblem[]> {
  if (!service.offeringId) return [];
  const rows = await db.service.findMany({
    where: { offeringId: service.offeringId },
    select: { id: true, offeringId: true, hairLength: true, priceType: true, price: true, isBookable: true },
  });
  const options = rows.map((row) => ({ ...row, pricePence: toPence(row.price) }));
  return nhsPriceProblemsFor(service.id, nhsPricesNotBelowStandard(options));
}
