import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  runOnJS,
  withSpring,
} from 'react-native-reanimated';
import { EDITOR_THEME } from './theme';

interface SwipeButtonProps {
  label: string;
  onTap: () => void;
  options: { label: string; onSelect: () => void }[];
  width?: number;
}

const OPTION_WIDTH = 40;
const OPTION_HEIGHT = 44;

export function SwipeButton({ label, onTap, options, width }: SwipeButtonProps) {
  const isPressed = useSharedValue(false);
  const showPopup = useSharedValue(false);
  const popupProgress = useSharedValue(0);
  const activeIndex = useSharedValue(-1);
  const didLongPress = useSharedValue(false);

  const numOptions = options.length;
  const buttonWidth = width ?? 44;

  const gesture = useMemo(() => {
    const handleTap = () => {
      onTap();
    };

    const handleSelect = (index: number) => {
      if (index >= 0 && index < options.length) {
        options[index].onSelect();
      }
    };

    const tapGesture = Gesture.Tap()
      .onBegin(() => {
        "worklet";
        isPressed.set(true);
        didLongPress.set(false);
      })
      .onEnd(() => {
        "worklet";
        // A long press activates the pan gesture above; don't also fire the default tap action.
        if (!didLongPress.value) {
          runOnJS(handleTap)();
        }
      })
      .onFinalize(() => {
        "worklet";
        if (!didLongPress.value) {
          isPressed.set(false);
        }
      });

    const panGesture = Gesture.Pan()
      .activateAfterLongPress(150)
      .onStart(() => {
        "worklet";
        didLongPress.set(true);
        isPressed.set(true);
        showPopup.set(true);
        popupProgress.set(withSpring(1, { damping: 18, stiffness: 260 }));
      })
      .onUpdate((e) => {
        "worklet";
        const popupWidth = numOptions * OPTION_WIDTH;
        const xInPopup = e.x + (popupWidth - buttonWidth) / 2;

        if (e.y < 0 && e.y > -80) {
          const index = Math.floor(xInPopup / OPTION_WIDTH);
          activeIndex.set(index >= 0 && index < numOptions ? index : -1);
        } else {
          activeIndex.set(-1);
        }
      })
      .onEnd(() => {
        "worklet";
        if (activeIndex.value !== -1) {
          runOnJS(handleSelect)(activeIndex.value);
        }
      })
      .onFinalize(() => {
        "worklet";
        isPressed.set(false);
        showPopup.set(false);
        popupProgress.set(withTiming(0, { duration: 120 }));
        activeIndex.set(-1);
      });

    return Gesture.Simultaneous(tapGesture, panGesture);
  }, [onTap, options, numOptions, buttonWidth, isPressed, showPopup, popupProgress, activeIndex, didLongPress]);

  const buttonStyle = useAnimatedStyle(() => {
    return {
      backgroundColor: isPressed.value ? '#444' : '#2D2D2D',
      transform: [{ scale: isPressed.value ? 0.95 : 1 }],
    };
  });

  const popupStyle = useAnimatedStyle(() => {
    const p = popupProgress.value;
    return {
      opacity: p,
      transform: [
        { translateY: p * (-OPTION_HEIGHT - 10) },
        { scale: 0.8 + p * 0.2 },
      ],
      pointerEvents: showPopup.value ? 'auto' : 'none',
    };
  });

  return (
    <View style={[styles.container, width !== undefined && { width }]}>
      {/* Popup Menu */}
      <Animated.View style={[styles.popup, popupStyle]}>
        {options.map((opt, i) => (
          <PopupOption key={i} index={i} label={opt.label} activeIndex={activeIndex} />
        ))}
      </Animated.View>

      <GestureDetector gesture={gesture}>
        <Animated.View
          style={[
            styles.button,
            buttonStyle,
            width !== undefined && { width: '100%', minWidth: width },
          ]}
        >
          <Text style={styles.label}>{label}</Text>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function PopupOption({ index, label, activeIndex }: { index: number, label: string, activeIndex: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const isActive = activeIndex.value === index;
    return {
      backgroundColor: isActive ? '#007AFF' : 'transparent',
    };
  });

  return (
    <Animated.View style={[styles.popupOption, style]}>
      <Text style={styles.popupLabel}>{label}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
    overflow: 'visible',
  },
  button: {
    height: 36,
    paddingHorizontal: 4,
    borderRadius: 6,
    backgroundColor: '#2D2D2D',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#444',
  },
  label: {
    color: '#D4D4D4',
    fontSize: 14,
    fontWeight: '500',
    fontFamily: EDITOR_THEME.fontFamily,
  },
  popup: {
    position: 'absolute',
    top: 0,
    flexDirection: 'row',
    backgroundColor: '#1E1E1E',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#444',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 5,
    zIndex: 1000,
  },
  popupOption: {
    width: OPTION_WIDTH,
    height: OPTION_HEIGHT,
    justifyContent: 'center',
    alignItems: 'center',
  },
  popupLabel: {
    color: '#D4D4D4',
    fontSize: 18,
    fontFamily: EDITOR_THEME.fontFamily,
  },
});
