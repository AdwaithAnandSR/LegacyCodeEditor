import {
  buildOptionSelectorGeometry,
  centerFractionFromDrag,
  findOptionIndexByValue,
  optionIndexForFraction,
  pointerFractionFromX,
  thumbRectForCenterFraction,
} from "../optionSelectorGeometry";

describe("option selector geometry", () => {
  test("splits equal-weight options into centered, contiguous segments", () => {
    const geometry = buildOptionSelectorGeometry([{}, {}, {}]);

    expect(geometry.count).toBe(3);
    expect(geometry.weights).toEqual([1, 1, 1]);
    expect(geometry.widths[0]).toBeCloseTo(1 / 3);
    expect(geometry.widths[1]).toBeCloseTo(1 / 3);
    expect(geometry.widths[2]).toBeCloseTo(1 / 3);
    expect(geometry.boundaries[0]).toBe(0);
    expect(geometry.boundaries[1]).toBeCloseTo(1 / 3);
    expect(geometry.boundaries[2]).toBeCloseTo(2 / 3);
    expect(geometry.boundaries[3]).toBe(1);
    expect(geometry.centers[0]).toBeCloseTo(1 / 6);
    expect(geometry.centers[1]).toBeCloseTo(0.5);
    expect(geometry.centers[2]).toBeCloseTo(5 / 6);
  });

  test("honors weights and falls back to 1 for invalid weights", () => {
    const weighted = buildOptionSelectorGeometry([
      { weight: 1 },
      { weight: 3 },
    ]);

    expect(weighted.widths).toEqual([0.25, 0.75]);
    expect(weighted.boundaries).toEqual([0, 0.25, 1]);
    expect(weighted.centers).toEqual([0.125, 0.625]);

    const sanitized = buildOptionSelectorGeometry([
      { weight: 0 },
      { weight: -2 },
      { weight: Number.NaN },
      { weight: Number.POSITIVE_INFINITY },
      {},
    ]);
    expect(sanitized.weights).toEqual([1, 1, 1, 1, 1]);
    sanitized.widths.forEach((width) => expect(width).toBeCloseTo(0.2));
    expect(sanitized.boundaries[sanitized.count]).toBe(1);
  });

  test("handles empty and single-option lists", () => {
    expect(buildOptionSelectorGeometry([])).toMatchObject({
      count: 0,
      weights: [],
      widths: [],
      boundaries: [],
      centers: [],
    });

    const single = buildOptionSelectorGeometry([{}]);
    expect(single.widths).toEqual([1]);
    expect(single.boundaries).toEqual([0, 1]);
    expect(single.centers).toEqual([0.5]);
  });

  test("resolves the controlled value to an option index", () => {
    const options = [
      { value: "always", label: "Always" },
      { value: "keyboard", label: "While keyboard active" },
      { value: "never", label: "Never" },
    ];

    expect(findOptionIndexByValue(options, "always")).toBe(0);
    expect(findOptionIndexByValue(options, "keyboard")).toBe(1);
    expect(findOptionIndexByValue(options, "never")).toBe(2);
    expect(findOptionIndexByValue(options, "missing")).toBe(0);
    expect(findOptionIndexByValue([], "missing")).toBe(0);
  });

  test("maps track fractions to options with boundaries owned by the right segment", () => {
    const boundaries = [0, 0.25, 0.765625, 1];

    expect(optionIndexForFraction(-1, boundaries)).toBe(0);
    expect(optionIndexForFraction(0, boundaries)).toBe(0);
    expect(optionIndexForFraction(0.2499, boundaries)).toBe(0);
    expect(optionIndexForFraction(0.25, boundaries)).toBe(1);
    expect(optionIndexForFraction(0.75, boundaries)).toBe(1);
    expect(optionIndexForFraction(0.765625, boundaries)).toBe(2);
    expect(optionIndexForFraction(1, boundaries)).toBe(2);
    expect(optionIndexForFraction(2, boundaries)).toBe(2);
    expect(optionIndexForFraction(0.5, [])).toBe(0);
  });

  test("converts pointer x-coordinates into clamped track fractions", () => {
    expect(pointerFractionFromX(4, 200, 4)).toBe(0);
    expect(pointerFractionFromX(104, 200, 4)).toBeCloseTo(0.5);
    expect(pointerFractionFromX(204, 200, 4)).toBe(1);
    expect(pointerFractionFromX(-20, 200, 4)).toBe(0);
    expect(pointerFractionFromX(400, 200, 4)).toBe(1);
    expect(pointerFractionFromX(104, 0, 4)).toBe(0);
  });

  test("converts drag translation into a clamped center fraction", () => {
    expect(centerFractionFromDrag(0.5, 20, 200)).toBeCloseTo(0.6);
    expect(centerFractionFromDrag(0.5, -150, 200)).toBe(0);
    expect(centerFractionFromDrag(0.5, 150, 200)).toBe(1);
    expect(centerFractionFromDrag(0.25, 50, 0)).toBe(0.25);
  });

  test("places the thumb exactly over every segment when centered on it", () => {
    const options = [
      { weight: 0.8 },
      { weight: 1.65 },
      { weight: 0.75 },
    ];
    const geometry = buildOptionSelectorGeometry(options);
    const trackWidth = 296;

    geometry.centers.forEach((center, index) => {
      const rect = thumbRectForCenterFraction(
        center,
        geometry.widths,
        geometry.centers,
        trackWidth,
      );

      expect(rect.left).toBeCloseTo(geometry.boundaries[index] * trackWidth, 6);
      expect(rect.width).toBeCloseTo(geometry.widths[index] * trackWidth, 6);
    });
  });

  test("morphs thumb width smoothly while dragging between unequal segments", () => {
    const geometry = buildOptionSelectorGeometry([{ weight: 1 }, { weight: 3 }]);
    const trackWidth = 200;

    const first = thumbRectForCenterFraction(
      geometry.centers[0],
      geometry.widths,
      geometry.centers,
      trackWidth,
    );
    expect(first.left).toBeCloseTo(0);
    expect(first.width).toBeCloseTo(50);

    const midpoint = thumbRectForCenterFraction(
      0.375,
      geometry.widths,
      geometry.centers,
      trackWidth,
    );
    expect(midpoint.left).toBeCloseTo(25);
    expect(midpoint.width).toBeCloseTo(100);

    const second = thumbRectForCenterFraction(
      geometry.centers[1],
      geometry.widths,
      geometry.centers,
      trackWidth,
    );
    expect(second.left).toBeCloseTo(50);
    expect(second.width).toBeCloseTo(150);

    const belowBoundary = thumbRectForCenterFraction(
      0.2499,
      geometry.widths,
      geometry.centers,
      trackWidth,
    );
    const aboveBoundary = thumbRectForCenterFraction(
      0.2501,
      geometry.widths,
      geometry.centers,
      trackWidth,
    );
    expect(Math.abs(aboveBoundary.left - belowBoundary.left)).toBeLessThan(0.05);
    expect(Math.abs(aboveBoundary.width - belowBoundary.width)).toBeLessThan(0.05);
  });

  test("clamps the thumb inside the track at both edges", () => {
    const geometry = buildOptionSelectorGeometry([{ weight: 1 }, { weight: 3 }]);

    const atStart = thumbRectForCenterFraction(0, geometry.widths, geometry.centers, 200);
    expect(atStart).toEqual({ left: 0, width: 50 });

    const nearStart = thumbRectForCenterFraction(
      0.05,
      geometry.widths,
      geometry.centers,
      200,
    );
    expect(nearStart.left).toBe(0);
    expect(nearStart.width).toBeGreaterThan(0);

    const atEnd = thumbRectForCenterFraction(1, geometry.widths, geometry.centers, 200);
    expect(atEnd.left).toBeCloseTo(50);
    expect(atEnd.width).toBeCloseTo(150);

    const nearEnd = thumbRectForCenterFraction(
      0.95,
      geometry.widths,
      geometry.centers,
      200,
    );
    expect(nearEnd.left).toBeCloseTo(50);
    expect(nearEnd.left + nearEnd.width).toBeCloseTo(200);
  });

  test("returns an empty thumb before layout or with no options", () => {
    const geometry = buildOptionSelectorGeometry([{}]);

    expect(thumbRectForCenterFraction(0.5, geometry.widths, geometry.centers, 0)).toEqual({
      left: 0,
      width: 0,
    });
    expect(thumbRectForCenterFraction(0.5, [], [], 200)).toEqual({
      left: 0,
      width: 0,
    });
  });
});
