import { penceToDecimalString } from './money';

/**
 * Website prices belong to the salon (owner decision 2026-12-10): they are set
 * in Admin → Services, deliberately LOWER than Fresha / Treatwell, and no
 * longer follow the Treatwell catalogue. The two scripts that write catalogue
 * prices — prisma/price-catalog/apply-price-catalog.ts and prisma/seed.ts —
 * therefore never change a price a database already holds unless the operator
 * passes `--force-prices` (or sets FORCE_PRICES=1); by default they print what
 * would change and stop. Pure, so both scripts and the tests share one rule.
 * docs/pricing/2026-12-10-website-prices-independent.md
 */

export const FORCE_PRICES_FLAG = '--force-prices';

/** A price as a script sees it: a row key (id or name), a label for people, pence. */
export type PricedRow = { key: string; label?: string; pence: number };

/** A stored price the script would replace (`newPence` null: the row would be deleted). */
export type PriceOverwrite = { key: string; label: string; currentPence: number; newPence: number | null };

/** True only for an explicit `--force-prices` argument or FORCE_PRICES=1 / true. */
export function forcePricesRequested(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): boolean {
  if (argv.includes(FORCE_PRICES_FLAG)) return true;
  const value = env.FORCE_PRICES?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

/**
 * Every stored price the plan would change. Rows are paired by key; several
 * rows may share a key (the seed matches by service name), and each stored row
 * is matched to an unused planned row with the same key and price first, so a
 * re-run over the same prices finds nothing. A stored row with no planned row
 * at all counts only when `removals` is set (the seed deletes and recreates
 * every service; the catalogue tool never deletes). New planned rows are not
 * overwrites: an empty database is always seeded.
 */
export function findPriceOverwrites(current: readonly PricedRow[], planned: readonly PricedRow[], options: { removals?: boolean } = {}): PriceOverwrite[] {
  const unused = new Map<string, number[]>();
  for (const row of planned) unused.set(row.key, [...(unused.get(row.key) ?? []), row.pence]);
  const unmatched: PricedRow[] = [];
  for (const row of current) {
    const prices = unused.get(row.key);
    const same = prices?.indexOf(row.pence) ?? -1;
    if (prices && same >= 0) prices.splice(same, 1);
    else unmatched.push(row);
  }
  const overwrites: PriceOverwrite[] = [];
  for (const row of unmatched) {
    const prices = unused.get(row.key);
    if (prices?.length) overwrites.push({ key: row.key, label: row.label ?? row.key, currentPence: row.pence, newPence: prices.shift()! });
    else if (options.removals) overwrites.push({ key: row.key, label: row.label ?? row.key, currentPence: row.pence, newPence: null });
  }
  return overwrites;
}

/** One line per overwrite: "Cut: £40.00 → £50.00" / "Cut: £40.00 → (deleted)". */
export function describePriceOverwrites(overwrites: readonly PriceOverwrite[]): string[] {
  return overwrites.map((row) => `${row.label}: £${penceToDecimalString(row.currentPence)} → ${row.newPence === null ? '(deleted)' : `£${penceToDecimalString(row.newPence)}`}`);
}

/** The refusal both scripts print when prices would change without the flag. */
export function priceOverwriteRefusal(overwrites: readonly PriceOverwrite[], what: string): string {
  return [
    `${what} would change ${overwrites.length} price(s) this database already holds:`,
    ...describePriceOverwrites(overwrites).map((line) => `  - ${line}`),
    'Website prices are set by the salon in Admin → Services since 2026-12 and no longer follow Treatwell.',
    `Nothing was changed. To overwrite them anyway, run again with ${FORCE_PRICES_FLAG} (or FORCE_PRICES=1).`,
  ].join('\n');
}
