'use client';

import { useT } from '@/i18n/client';

/**
 * Where each hair length ends, as a line drawing: SHORT above the first line
 * (ear level), MEDIUM to the shoulders, LONG to the chest, EXTRA_LONG below.
 * Drawn after the salon's reference chart (Dec 2026), in the monochrome
 * palette. All four bands always show, so a customer can place themselves
 * whatever the offering offers. Labels are the pricing.hairLength.* strings.
 */
export const HAIR_LENGTH_BANDS = [
  { length: 'SHORT', labelY: 42 },
  { length: 'MEDIUM', labelY: 92 },
  { length: 'LONG', labelY: 151 },
  { length: 'EXTRA_LONG', labelY: 198 },
] as const;

/** The three dividing lines' heights in the drawing, top to bottom. */
const DIVIDERS = [58, 118, 176];

export function HairLengthChart() {
  const t = useT('pricing');
  return (
    <details open className="mb-4 rounded-lg border border-zinc-200 bg-white">
      <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-zinc-700">{t('lengthChart.title')}</summary>
      <svg
        role="img"
        aria-label={t('lengthChart.alt')}
        viewBox="0 0 280 210"
        className="mx-auto block w-full max-w-[280px] px-3 pb-3"
      >
        <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} className="stroke-zinc-700">
          {/* hair, outer edge and parting */}
          <path d="M100 12 C78 12 62 34 62 58 L53 176 M100 12 C122 12 138 34 138 58 L147 176 M100 12 L100 29" />
          {/* face */}
          <ellipse cx={100} cy={61} rx={23} ry={32} />
          {/* hair, inner strands beside the face and neck */}
          <path d="M77 66 L73 176 M123 66 L127 176" />
          {/* neck */}
          <path d="M85 88 L85 104 Q85 111 76 115 M115 88 L115 104 Q115 111 124 115" />
          {/* shoulders */}
          <path d="M58 118 Q37 122 36 142 L36 176 M142 118 Q163 122 164 142 L164 176" />
        </g>
        <g strokeWidth={1} className="stroke-zinc-400">
          {DIVIDERS.map((y) => (
            <line key={y} x1={14} x2={266} y1={y} y2={y} />
          ))}
        </g>
        <g textAnchor="middle" fontSize={11} letterSpacing={0.5} className="fill-zinc-800">
          {HAIR_LENGTH_BANDS.map((band) => (
            <text key={band.length} x={222} y={band.labelY}>
              {t.dynamic(`hairLength.${band.length}`)}
            </text>
          ))}
        </g>
      </svg>
    </details>
  );
}
