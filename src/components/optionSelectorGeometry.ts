export interface WeightedOptionLike {
  readonly weight?: number;
}

export interface OptionSelectorGeometry {
  readonly count: number;
  /** Sanitized flex weights, in option order. */
  readonly weights: number[];
  /** Each option's share of the track width (sums to 1). */
  readonly widths: number[];
  /** Cumulative option edges: [0, ..., 1], length count + 1. */
  readonly boundaries: number[];
  /** Each option's center as a fraction of the track width. */
  readonly centers: number[];
  readonly signature: string;
}

export interface ThumbRect {
  readonly left: number;
  readonly width: number;
}

const DEFAULT_WEIGHT = 1;

function normalizeWeight(weight: number | undefined): number {
  return typeof weight === "number" && Number.isFinite(weight) && weight > 0
    ? weight
    : DEFAULT_WEIGHT;
}

export function buildOptionSelectorGeometry(
  options: readonly WeightedOptionLike[],
): OptionSelectorGeometry {
  const count = options.length;
  if (count === 0) {
    return {
      count: 0,
      weights: [],
      widths: [],
      boundaries: [],
      centers: [],
      signature: "0",
    };
  }

  const weights = options.map((option) => normalizeWeight(option.weight));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const widths: number[] = [];
  const boundaries: number[] = [0];
  const centers: number[] = [];

  let cumulative = 0;
  for (let index = 0; index < count; index += 1) {
    const isLast = index === count - 1;
    // Pin the last edge to exactly 1 so rounding never leaves a gap.
    const width = isLast ? 1 - cumulative : weights[index] / totalWeight;
    const end = isLast ? 1 : cumulative + width;
    widths.push(width);
    boundaries.push(end);
    centers.push((cumulative + end) / 2);
    cumulative = end;
  }

  const signature = `${count}:${widths
    .map((width) => width.toPrecision(6))
    .join(",")}`;

  return { count, weights, widths, boundaries, centers, signature };
}

export function findOptionIndexByValue<T>(
  options: readonly { readonly value: T }[],
  value: T,
): number {
  const index = options.findIndex((option) => option.value === value);
  return index === -1 ? 0 : index;
}

/**
 * Converts a pointer x-coordinate (relative to the selector's outer view) into
 * a clamped fraction of the inner track. `inset` is border + padding on one side.
 */
export function pointerFractionFromX(
  x: number,
  trackWidth: number,
  inset: number,
): number {
  "worklet";
  if (trackWidth <= 0) return 0;
  const fraction = (x - inset) / trackWidth;
  return Math.min(1, Math.max(0, fraction));
}

/**
 * Maps a horizontal drag translation to a clamped thumb-center fraction.
 * Using translation (rather than the pointer's absolute x) keeps the thumb
 * under the finger without jumping when the drag starts off-center.
 */
export function centerFractionFromDrag(
  originCenterFraction: number,
  translationX: number,
  trackWidth: number,
): number {
  "worklet";
  if (trackWidth <= 0) return originCenterFraction;
  const next = originCenterFraction + translationX / trackWidth;
  return Math.min(1, Math.max(0, next));
}

/**
 * Returns the option whose segment contains the given track fraction.
 * Exact boundaries belong to the segment on the right.
 */
export function optionIndexForFraction(
  fraction: number,
  boundaries: readonly number[],
): number {
  "worklet";
  const count = boundaries.length - 1;
  if (count <= 0) return 0;

  const clamped = Math.min(1, Math.max(0, fraction));
  for (let index = 0; index < count - 1; index += 1) {
    if (clamped < boundaries[index + 1]) {
      return index;
    }
  }
  return count - 1;
}

/**
 * Thumb width (as a track fraction) at a given center position.
 * Widths are linearly morphed between neighboring option centers so the thumb
 * smoothly changes size while dragging across options of different weights.
 */
export function optionWidthFractionAtCenter(
  centerFraction: number,
  widths: readonly number[],
  centers: readonly number[],
): number {
  "worklet";
  const count = widths.length;
  if (count === 0 || centers.length !== count) return 0;
  if (count === 1) return widths[0];
  if (centerFraction <= centers[0]) return widths[0];
  if (centerFraction >= centers[count - 1]) return widths[count - 1];

  for (let index = 0; index < count - 1; index += 1) {
    const leftCenter = centers[index];
    const rightCenter = centers[index + 1];
    if (centerFraction <= rightCenter) {
      const span = rightCenter - leftCenter;
      const progress = span > 0 ? (centerFraction - leftCenter) / span : 0;
      return widths[index] + (widths[index + 1] - widths[index]) * progress;
    }
  }
  return widths[count - 1];
}

/**
 * Pixel geometry for the thumb. At every option center this resolves to that
 * option's exact segment; between centers the thumb follows the finger and
 * morphs its width, clamped inside the track.
 */
export function thumbRectForCenterFraction(
  centerFraction: number,
  widths: readonly number[],
  centers: readonly number[],
  trackWidth: number,
): ThumbRect {
  "worklet";
  if (trackWidth <= 0 || widths.length === 0 || centers.length !== widths.length) {
    return { left: 0, width: 0 };
  }

  const widthFraction = optionWidthFractionAtCenter(
    centerFraction,
    widths,
    centers,
  );
  const width = Math.max(0, widthFraction * trackWidth);
  const maxLeft = Math.max(0, trackWidth - width);
  const clampedCenter = Math.min(1, Math.max(0, centerFraction));
  const rawLeft = clampedCenter * trackWidth - width / 2;

  return {
    left: Math.min(maxLeft, Math.max(0, rawLeft)),
    width,
  };
}
