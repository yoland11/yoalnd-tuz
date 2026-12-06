import type { CSSProperties, ReactNode } from "react";

/**
 * «حبر الدينار»: the accounting section's own drawing parts. Styling lives in
 * src/index.css under `.ajn-dinar`; these components only carry geometry.
 */

export type Ink = "teal" | "teal-2" | "brown" | "plum" | "navy";

export function inkStyle(ink: Ink): CSSProperties {
  return { "--ink": `var(--ink-${ink})` } as CSSProperties;
}

/** A woven rope of phase-shifted sine strands, the linework behind banknote borders. */
function ropePaths({ width, center, swell, pinch, wave, beat, strands, step }: {
  width: number; center: number; swell: number; pinch: number; wave: number; beat: number; strands: number; step: number;
}) {
  const paths: string[] = [];
  for (let strand = 0; strand < strands; strand += 1) {
    const phase = (strand / strands) * Math.PI * 2;
    const points: string[] = [];
    for (let x = 0; x <= width; x += step) {
      const amplitude = swell + pinch * Math.cos((2 * Math.PI * x) / beat);
      const y = center + amplitude * Math.sin((2 * Math.PI * x) / wave + phase);
      points.push(`${x.toFixed(0)} ${y.toFixed(1)}`);
    }
    paths.push(`M${points.join("L")}`);
  }
  return paths;
}

const BAND_ROPE = ropePaths({ width: 620, center: 80, swell: 40, pinch: 26, wave: 124, beat: 310, strands: 9, step: 5 });
const BAND_EDGE = ropePaths({ width: 620, center: 80, swell: 70, pinch: 4, wave: 62, beat: 620, strands: 2, step: 5 });

export function DinarGuilloche({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 620 160" preserveAspectRatio="xMinYMid slice" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
      <g strokeWidth={0.75}>{BAND_ROPE.map((d) => <path key={d.slice(0, 24)} d={d} />)}</g>
      <g strokeWidth={0.5} opacity={0.7}>{BAND_EDGE.map((d) => <path key={d.slice(0, 24)} d={d} />)}</g>
    </svg>
  );
}

const PETAL_ANGLES = [0, 30, 60, 90, 120, 150];

/** The rosette printed as a faint watermark in the corner of each figure sheet. */
export function Rosette({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 96 96" fill="none" stroke="currentColor" strokeWidth={0.9} aria-hidden="true" focusable="false">
      <circle cx="48" cy="48" r="44" />
      <circle cx="48" cy="48" r="38.5" strokeDasharray="1.4 2.2" />
      {PETAL_ANGLES.map((angle) => <ellipse key={angle} cx="48" cy="48" rx="34" ry="13" transform={`rotate(${angle} 48 48)`} />)}
      <circle cx="48" cy="48" r="8" />
    </svg>
  );
}

/**
 * The trial-balance seal. Closed, solid and teal when debit equals credit (its
 * ring draws itself closed once); open, dashed and brown when they differ.
 */
export function GuillocheSeal({ balanced, size = 96 }: { balanced: boolean; size?: number }) {
  return (
    <svg className="ajn-seal shrink-0" data-balanced={balanced ? "true" : "false"} width={size} height={size} viewBox="0 0 96 96" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
      <circle className="ajn-seal-ring" cx="48" cy="48" r="44" strokeWidth={1.2} strokeLinecap="round" transform="rotate(-90 48 48)" />
      <circle cx="48" cy="48" r="38.5" strokeWidth={0.6} strokeDasharray="1.4 2.2" opacity={0.8} />
      <g className="ajn-seal-petals" strokeWidth={0.75} opacity={0.85}>
        {PETAL_ANGLES.map((angle) => <ellipse key={angle} cx="48" cy="48" rx="34" ry="13" transform={`rotate(${angle} 48 48)`} />)}
      </g>
      <g className="ajn-seal-core">
        {balanced
          ? <circle cx="48" cy="48" r="9" fill="currentColor" stroke="none" />
          : <circle cx="48" cy="48" r="9" strokeWidth={1.1} strokeDasharray="2.4 2.4" />}
      </g>
    </svg>
  );
}

/** A banknote sheet: thin ink band on top, rosette watermark in the far corner. */
export function InkSheet({ ink, className = "", children, as: Tag = "section", labelledBy }: {
  ink: Ink; className?: string; children: ReactNode; as?: "section" | "div" | "article"; labelledBy?: string;
}) {
  return (
    <Tag className={`ajn-ink-sheet ${className}`} style={inkStyle(ink)} aria-labelledby={labelledBy}>
      <Rosette className="ajn-ink-watermark" />
      <div className="relative">{children}</div>
    </Tag>
  );
}
