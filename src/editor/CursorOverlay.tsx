/* eslint-disable react-hooks/immutability */
import React, { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  withRepeat,
  withTiming,
  withDelay,
  cancelAnimation,
  type SharedValue,
} from "react-native-reanimated";
import { EDITOR_THEME } from "./theme";

export interface CursorOverlayProps {
  docX: SharedValue<number>;
  docY: SharedValue<number>;
  scrollX: SharedValue<number>;
  scrollY: SharedValue<number>;
  gutterWidth: SharedValue<number>;
  visible: SharedValue<boolean>;
  active?: boolean;
  activityCount: SharedValue<number>;
}

export function CursorOverlay({
  docX,
  docY,
  scrollX,
  scrollY,
  gutterWidth,
  visible,
  active = true,
  activityCount,
}: CursorOverlayProps) {
  const opacity = useSharedValue(1);
  const activeSV = useSharedValue(active);

  useAnimatedReaction(
    () => activityCount.value,
    (curr, prev) => {
      "worklet";
      if (curr !== prev && activeSV.value) {
        cancelAnimation(opacity);
        opacity.value = 1;
        opacity.value = withDelay(
          400,
          withRepeat(
            withTiming(0, { duration: EDITOR_THEME.cursorBlinkIntervalMs }),
            -1,
            true,
          ),
        );
      }
    },
  );

  useEffect(() => {
    activeSV.value = active;
    if (!active) {
      cancelAnimation(opacity);
      opacity.value = 0;
      return;
    }

    cancelAnimation(opacity);
    opacity.value = 1;
    opacity.value = withDelay(
      400,
      withRepeat(
        withTiming(0, { duration: EDITOR_THEME.cursorBlinkIntervalMs }),
        -1,
        true,
      ),
    );

    return () => {
      cancelAnimation(opacity);
    };
  }, [active, activeSV, opacity]);

  const animatedStyle = useAnimatedStyle(() => {
    const screenX = docX.value - scrollX.value;
    const screenY = docY.value - scrollY.value;
    const isBehindGutter = screenX < gutterWidth.value;
    return {
      opacity: visible.value && !isBehindGutter ? opacity.value : 0,
      transform: [{ translateX: screenX }, { translateY: screenY }],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.cursor,
        {
          width: EDITOR_THEME.cursorWidth,
          height: EDITOR_THEME.lineHeight,
          backgroundColor: EDITOR_THEME.cursorColor,
        },
        animatedStyle,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  cursor: {
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 10,
  },
});
