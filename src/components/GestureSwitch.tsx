import { useCallback, useEffect, useMemo } from "react";
import { Pressable, StyleSheet } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  interpolateColor,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

const TRACK_WIDTH = 52;
const TRACK_HEIGHT = 30;
const TRACK_BORDER_WIDTH = 1;
const THUMB_SIZE = 24;
const THUMB_INSET = (TRACK_HEIGHT - THUMB_SIZE) / 2 - TRACK_BORDER_WIDTH;
const THUMB_TRAVEL = TRACK_WIDTH - THUMB_SIZE - THUMB_INSET * 2 - TRACK_BORDER_WIDTH * 2;

const PAN_ACTIVATION_X = 6;
const PAN_FAIL_Y = 12;
const SWITCH_SPRING = {
  damping: 20,
  stiffness: 320,
  mass: 0.65,
};

export interface GestureSwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}

/**
 * A compact switch controlled by tap or horizontal drag. The thumb follows the
 * finger while dragging and springs to the nearest state on release.
 */
export function GestureSwitch({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  testID,
}: GestureSwitchProps) {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(value ? 1 : 0);
  const currentValue = useSharedValue(value ? 1 : 0);
  const dragOrigin = useSharedValue(value ? 1 : 0);
  const isDragging = useSharedValue(false);
  const pressed = useSharedValue(false);

  const commitValue = useCallback(
    (nextValue: boolean) => {
      onValueChange(nextValue);
    },
    [onValueChange],
  );

  useEffect(() => {
    const target = value ? 1 : 0;
    currentValue.set(target);
    if (isDragging.value) return;

    progress.set(
      reduceMotion ? target : withSpring(target, SWITCH_SPRING),
    );
  }, [value, reduceMotion, currentValue, isDragging, progress]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!disabled)
        .activeOffsetX([-PAN_ACTIVATION_X, PAN_ACTIVATION_X])
        .failOffsetY([-PAN_FAIL_Y, PAN_FAIL_Y])
        .maxPointers(1)
        .onStart(() => {
          "worklet";
          isDragging.set(true);
          pressed.set(true);
          dragOrigin.set(currentValue.value);
        })
        .onUpdate((event) => {
          "worklet";
          if (!isDragging.value) return;

          const next = dragOrigin.value + event.translationX / THUMB_TRAVEL;
          progress.set(Math.min(1, Math.max(0, next)));
        })
        .onEnd((event, success) => {
          "worklet";
          if (!success || !isDragging.value) return;

          let target: number;
          if (event.velocityX > 350) {
            target = 1;
          } else if (event.velocityX < -350) {
            target = 0;
          } else {
            target = progress.value >= 0.5 ? 1 : 0;
          }

          const previous = currentValue.value;
          currentValue.set(target);
          progress.set(
            reduceMotion ? target : withSpring(target, SWITCH_SPRING),
          );

          if (target !== previous) {
            runOnJS(commitValue)(target === 1);
          }
        })
        .onFinalize((_event, success) => {
          "worklet";
          isDragging.set(false);
          pressed.set(false);
          if (success) return;

          const target = currentValue.value;
          progress.set(
            reduceMotion ? target : withSpring(target, SWITCH_SPRING),
          );
        }),
    [
      disabled,
      reduceMotion,
      commitValue,
      currentValue,
      dragOrigin,
      isDragging,
      pressed,
      progress,
    ],
  );

  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      progress.value,
      [0, 1],
      ["#2D2D31", "#0E7AD4"],
    ),
    borderColor: interpolateColor(
      progress.value,
      [0, 1],
      ["#4A4A4F", "#2F96EA"],
    ),
    transform: [{ scale: pressed.value ? 0.96 : 1 }],
  }));

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: progress.value * THUMB_TRAVEL },
      { scale: pressed.value ? 1.08 : 1 },
    ],
  }));

  return (
    <GestureDetector gesture={panGesture} touchAction="pan-y" userSelect="none">
      <Animated.View style={[styles.container, disabled && styles.disabled]}>
        <Pressable
          onPress={() => onValueChange(!value)}
          onPressIn={() => {
            pressed.set(true);
          }}
          onPressOut={() => {
            pressed.set(false);
          }}
          disabled={disabled}
          hitSlop={8}
          accessibilityRole="switch"
          accessibilityLabel={accessibilityLabel}
          accessibilityState={{ checked: value, disabled }}
          style={styles.pressable}
          testID={testID}
        >
          <Animated.View style={[styles.track, trackStyle]}>
            <Animated.View style={[styles.thumb, thumbStyle]} />
          </Animated.View>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
  },
  disabled: {
    opacity: 0.45,
  },
  pressable: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
  },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    borderWidth: TRACK_BORDER_WIDTH,
    justifyContent: "center",
    paddingHorizontal: THUMB_INSET,
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: "#F2F2F2",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.32,
    shadowRadius: 3,
    elevation: 3,
  },
});
