import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  interpolateColor,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import {
  buildOptionSelectorGeometry,
  centerFractionFromDrag,
  findOptionIndexByValue,
  optionIndexForFraction,
  pointerFractionFromX,
  thumbRectForCenterFraction,
} from "./optionSelectorGeometry";

const TRACK_PADDING = 3;
const TRACK_BORDER_WIDTH = 1;
/** Distance from the outer edge of the track to the content area. */
const TRACK_INSET = TRACK_PADDING + TRACK_BORDER_WIDTH;

const PAN_ACTIVATION_X = 8;
const PAN_FAIL_Y = 12;

const SELECTION_SPRING = {
  damping: 24,
  stiffness: 280,
  mass: 0.7,
};

const DRAG_LIFT = 0.03;
const DRAG_SCALE_DURATION = 120;
const LABEL_COLOR_DURATION = 150;

export interface GestureOptionSelectorOption<
  T extends string | number = string,
> {
  value: T;
  label: string;
  description?: string;
  /**
   * Relative horizontal share of the track. Use larger values for longer
   * labels so they stay on one line. Defaults to 1.
   */
  weight?: number;
  /** Overrides the label announced by screen readers. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

export interface GestureOptionSelectorColors {
  track: string;
  trackBorder: string;
  thumb: string;
  thumbBorder: string;
  label: string;
  labelSelected: string;
  description: string;
  descriptionSelected: string;
}

export const DEFAULT_GESTURE_OPTION_SELECTOR_COLORS: GestureOptionSelectorColors =
  {
    track: "#1F1F22",
    trackBorder: "#3A3A3D",
    thumb: "#0E7AD4",
    thumbBorder: "#2F96EA",
    label: "#B8B8BF",
    labelSelected: "#FFFFFF",
    description: "#9A9A9A",
    descriptionSelected: "#DCEBFA",
  };

export interface GestureOptionSelectorProps<
  T extends string | number = string,
> {
  options: readonly GestureOptionSelectorOption<T>[];
  value: T;
  onChange: (value: T, index: number) => void;
  /** Accessible name for the radio group. */
  accessibilityLabel?: string;
  disabled?: boolean;
  colors?: Partial<GestureOptionSelectorColors>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A segmented option selector driven by a horizontal pan gesture and
 * Reanimated.
 *
 * - Touch a segment and drag: that option becomes the drag origin and the
 *   thumb follows the finger, previewing the option under its center.
 * - Release: the segment under the thumb wins and it springs into place.
 * - Tap or use a screen reader: the option's Pressable selects it directly.
 * - Vertical movement is handed off to parent scroll views.
 */
export function GestureOptionSelector<T extends string | number>({
  options,
  value,
  onChange,
  accessibilityLabel,
  disabled = false,
  colors,
  style,
  testID,
}: GestureOptionSelectorProps<T>) {
  const palette = useMemo(
    () => ({
      ...DEFAULT_GESTURE_OPTION_SELECTOR_COLORS,
      ...colors,
    }),
    [colors],
  );

  const geometry = useMemo(
    () => buildOptionSelectorGeometry(options),
    [options],
  );
  const initialIndex = findOptionIndexByValue(options, value);

  const selectedIndex = useSharedValue(initialIndex);
  const activeIndex = useSharedValue(initialIndex);
  const previewIndex = useSharedValue(initialIndex);
  const centerFraction = useSharedValue(geometry.centers[initialIndex] ?? 0);
  const dragOriginCenter = useSharedValue(geometry.centers[initialIndex] ?? 0);
  const trackWidth = useSharedValue(0);
  const isDragging = useSharedValue(false);
  const reduceMotion = useReducedMotion();

  const selectIndex = useCallback(
    (requestedIndex: number) => {
      const count = geometry.count;
      if (count === 0) return;

      const index = Math.min(Math.max(requestedIndex, 0), count - 1);
      const option = options[index];
      if (!option) return;

      const nextCenter = geometry.centers[index] ?? 0;
      selectedIndex.set(index);
      activeIndex.set(index);
      previewIndex.set(index);
      centerFraction.set(
        reduceMotion ? nextCenter : withSpring(nextCenter, SELECTION_SPRING),
      );

      if (option.value !== value) {
        onChange(option.value, index);
      }
    },
    [
      options,
      geometry,
      value,
      onChange,
      reduceMotion,
      selectedIndex,
      activeIndex,
      previewIndex,
      centerFraction,
    ],
  );

  // Keep the thumb and accessibility state in sync with the controlled value
  // and with changes to option weights/count.
  const syncedGeometrySignatureRef = useRef(geometry.signature);
  useEffect(() => {
    const nextIndex = findOptionIndexByValue(options, value);
    const geometryChanged =
      syncedGeometrySignatureRef.current !== geometry.signature;
    syncedGeometrySignatureRef.current = geometry.signature;

    if (!geometryChanged && selectedIndex.value === nextIndex) {
      return;
    }

    selectedIndex.set(nextIndex);
    activeIndex.set(nextIndex);
    previewIndex.set(nextIndex);
    const nextCenter = geometry.centers[nextIndex] ?? 0;
    centerFraction.set(
      reduceMotion ? nextCenter : withSpring(nextCenter, SELECTION_SPRING),
    );
  }, [
    options,
    value,
    geometry,
    reduceMotion,
    selectedIndex,
    activeIndex,
    previewIndex,
    centerFraction,
  ]);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      trackWidth.set(
        Math.max(0, event.nativeEvent.layout.width - TRACK_INSET * 2),
      );
    },
    [trackWidth],
  );

  const panGesture = useMemo(() => {
    const { boundaries, centers, count } = geometry;

    const previewAtTranslation = (translationX: number) => {
      "worklet";
      const width = trackWidth.value;
      if (width <= 0 || count === 0) return;

      const fraction = centerFractionFromDrag(
        dragOriginCenter.value,
        translationX,
        width,
      );
      const index = optionIndexForFraction(fraction, boundaries);
      centerFraction.set(fraction);
      previewIndex.set(index);
      activeIndex.set(index);
    };

    return Gesture.Pan()
      .enabled(!disabled && count > 0)
      .activeOffsetX([-PAN_ACTIVATION_X, PAN_ACTIVATION_X])
      .failOffsetY([-PAN_FAIL_Y, PAN_FAIL_Y])
      .maxPointers(1)
      .onStart((event) => {
        "worklet";
        const width = trackWidth.value;
        if (width <= 0 || count === 0) return;

        // Pick up the segment where the finger first landed so touching an
        // unselected option and dragging selects it immediately instead of
        // dragging from the previously selected option.
        const touchStartX = event.x - event.translationX;
        const touchStartFraction = pointerFractionFromX(
          touchStartX,
          width,
          TRACK_INSET,
        );
        const touchedIndex = optionIndexForFraction(
          touchStartFraction,
          boundaries,
        );
        const originCenter = centers[touchedIndex] ?? 0;

        isDragging.set(true);
        dragOriginCenter.set(originCenter);
        previewAtTranslation(event.translationX);
      })
      .onUpdate((event) => {
        "worklet";
        if (!isDragging.value) return;
        previewAtTranslation(event.translationX);
      })
      .onEnd((_event, success) => {
        "worklet";
        if (!success || !isDragging.value) return;
        runOnJS(selectIndex)(previewIndex.value);
      })
      .onFinalize((_event, success) => {
        "worklet";
        const wasDragging = isDragging.value;
        isDragging.set(false);
        if (success || !wasDragging) return;

        const fallbackIndex = Math.min(
          Math.max(selectedIndex.value, 0),
          Math.max(count - 1, 0),
        );
        activeIndex.set(fallbackIndex);
        previewIndex.set(fallbackIndex);
        const fallbackCenter = count > 0 ? centers[fallbackIndex] : 0;
        centerFraction.set(
          reduceMotion
            ? fallbackCenter
            : withSpring(fallbackCenter, SELECTION_SPRING),
        );
      });
  }, [
    geometry,
    disabled,
    reduceMotion,
    selectIndex,
    trackWidth,
    centerFraction,
    dragOriginCenter,
    previewIndex,
    activeIndex,
    selectedIndex,
    isDragging,
  ]);

  const dragProgress = useDerivedValue(() => {
    const target = isDragging.value ? 1 : 0;
    return reduceMotion
      ? target
      : withTiming(target, { duration: DRAG_SCALE_DURATION });
  });

  const thumbStyle = useAnimatedStyle(() => {
    const { left, width } = thumbRectForCenterFraction(
      centerFraction.value,
      geometry.widths,
      geometry.centers,
      trackWidth.value,
    );

    return {
      width,
      opacity: width > 0 ? 1 : 0,
      transform: [
        { translateX: left },
        { scale: 1 + dragProgress.value * DRAG_LIFT },
      ],
    };
  });

  if (options.length === 0) {
    return null;
  }

  return (
    <GestureDetector gesture={panGesture} touchAction="pan-y" userSelect="none">
      <View
        testID={testID}
        style={[
          styles.container,
          {
            backgroundColor: palette.track,
            borderColor: palette.trackBorder,
          },
          disabled && styles.disabled,
          style,
        ]}
        onLayout={handleLayout}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              backgroundColor: palette.thumb,
              borderColor: palette.thumbBorder,
            },
            thumbStyle,
          ]}
        />
        <View
          style={styles.optionsRow}
          accessibilityRole="radiogroup"
          accessibilityLabel={accessibilityLabel}
        >
          {options.map((option, index) => (
            <OptionItem
              key={option.value}
              option={option}
              index={index}
              selected={option.value === value}
              disabled={disabled}
              flexWeight={geometry.weights[index] ?? 1}
              activeIndex={activeIndex}
              colors={palette}
              reduceMotion={reduceMotion}
              onSelect={selectIndex}
              testID={testID}
            />
          ))}
        </View>
      </View>
    </GestureDetector>
  );
}

interface OptionItemProps<T extends string | number> {
  option: GestureOptionSelectorOption<T>;
  index: number;
  selected: boolean;
  disabled: boolean;
  flexWeight: number;
  activeIndex: SharedValue<number>;
  colors: GestureOptionSelectorColors;
  reduceMotion: boolean;
  onSelect: (index: number) => void;
  testID?: string;
}

function OptionItem<T extends string | number>({
  option,
  index,
  selected,
  disabled,
  flexWeight,
  activeIndex,
  colors,
  reduceMotion,
  onSelect,
  testID,
}: OptionItemProps<T>) {
  const emphasis = useDerivedValue(() => {
    const target = activeIndex.value === index ? 1 : 0;
    return reduceMotion
      ? target
      : withTiming(target, { duration: LABEL_COLOR_DURATION });
  });

  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(
      emphasis.value,
      [0, 1],
      [colors.label, colors.labelSelected],
    ),
  }));

  const descriptionStyle = useAnimatedStyle(() => ({
    color: interpolateColor(
      emphasis.value,
      [0, 1],
      [colors.description, colors.descriptionSelected],
    ),
  }));

  const optionAccessibilityLabel =
    option.accessibilityLabel ??
    (option.description ? `${option.label}, ${option.description}` : option.label);

  return (
    <Pressable
      style={[styles.option, { flexGrow: flexWeight }]}
      onPress={() => onSelect(index)}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={optionAccessibilityLabel}
      accessibilityHint={option.accessibilityHint}
      testID={testID ? `${testID}-option-${index}` : undefined}
    >
      <Animated.Text style={[styles.label, labelStyle]}>
        {option.label}
      </Animated.Text>
      {option.description ? (
        <Animated.Text style={[styles.description, descriptionStyle]}>
          {option.description}
        </Animated.Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "relative",
    borderRadius: 12,
    borderWidth: TRACK_BORDER_WIDTH,
    padding: TRACK_PADDING,
  },
  disabled: {
    opacity: 0.5,
  },
  thumb: {
    position: "absolute",
    left: TRACK_PADDING,
    top: TRACK_PADDING,
    bottom: TRACK_PADDING,
    borderRadius: 9,
    borderWidth: 1,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 3,
  },
  optionsRow: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  option: {
    flexBasis: 0,
    flexShrink: 1,
    minHeight: 40,
    paddingHorizontal: 6,
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.1,
    textAlign: "center",
  },
  description: {
    fontSize: 10,
    fontWeight: "500",
    marginTop: 2,
    textAlign: "center",
  },
});
