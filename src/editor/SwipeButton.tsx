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

const { accessory } = EDITOR_THEME;
const OPTION_WIDTH = 36;
const OPTION_HEIGHT = 42;
const POPUP_GAP = 8;
const BUTTON_HEIGHT = 36;

function usesSymbolTypography(label: string): boolean {
  return !/[A-Za-z]{2,}/.test(label);
}

export function SwipeButton({ label, onTap, options, width }: SwipeButtonProps) {
  const isPressed = useSharedValue(false);
  const showPopup = useSharedValue(false);
  const popupProgress = useSharedValue(0);
  const activeIndex = useSharedValue(-1);
  const didLongPress = useSharedValue(false);

  const numOptions = options.length;
  const buttonWidth = width ?? 44;
  const popupWidth = numOptions * OPTION_WIDTH;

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
  }, [
    onTap,
    options,
    numOptions,
    buttonWidth,
    popupWidth,
    isPressed,
    showPopup,
    popupProgress,
    activeIndex,
    didLongPress,
  ]);

  const buttonStyle = useAnimatedStyle(() => {
    const highlighted = showPopup.value;
    return {
      backgroundColor: highlighted
        ? accessory.accent
        : isPressed.value
          ? accessory.keyPressed
          : accessory.key,
      borderColor: highlighted ? accessory.accentBorder : accessory.keyBorder,
      transform: [{ scale: isPressed.value ? 0.96 : 1 }],
    };
  });

  const popupStyle = useAnimatedStyle(() => {
    const p = popupProgress.value;
    return {
      opacity: p,
      transform: [
        { translateY: p * (-OPTION_HEIGHT - POPUP_GAP) },
        { scale: 0.82 + p * 0.18 },
      ],
      pointerEvents: showPopup.value ? 'auto' : 'none',
    };
  });

  const symbolLabel = usesSymbolTypography(label);

  return (
    <View style={[styles.container, width !== undefined && { width }]}>
      {/* Popup Menu */}
      <Animated.View
        style={[
          styles.popup,
          { left: (buttonWidth - popupWidth) / 2, width: popupWidth },
          popupStyle,
        ]}
      >
        {options.map((opt, i) => (
          <PopupOption
            key={i}
            index={i}
            label={opt.label}
            activeIndex={activeIndex}
            isLast={i === options.length - 1}
          />
        ))}
      </Animated.View>

      <GestureDetector gesture={gesture}>
        <Animated.View
          style={[
            styles.button,
            buttonStyle,
            width !== undefined && { width: '100%', minWidth: width },
          ]}
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint="Long press and drag for more options"
        >
          <Text
            style={[
              styles.label,
              symbolLabel ? styles.symbolLabel : styles.commandLabel,
            ]}
            numberOfLines={1}
          >
            {label}
          </Text>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function PopupOption({
  index,
  label,
  activeIndex,
  isLast,
}: {
  index: number;
  label: string;
  activeIndex: SharedValue<number>;
  isLast: boolean;
}) {
  const style = useAnimatedStyle(() => {
    const isActive = activeIndex.value === index;
    return {
      backgroundColor: isActive ? accessory.accent : 'transparent',
    };
  });

  const symbolLabel = usesSymbolTypography(label);

  return (
    <Animated.View
      style={[
        styles.popupOption,
        !isLast && styles.popupOptionDivider,
        style,
      ]}
    >
      <Text
        style={[
          styles.popupLabel,
          symbolLabel ? styles.symbolLabel : styles.commandLabel,
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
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
    height: BUTTON_HEIGHT,
    paddingHorizontal: 4,
    borderRadius: 10,
    backgroundColor: accessory.key,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: accessory.keyBorder,
  },
  label: {
    color: accessory.keyText,
    textAlign: 'center',
  },
  symbolLabel: {
    fontFamily: EDITOR_THEME.fontFamily,
    fontSize: 15,
    fontWeight: '600',
  },
  commandLabel: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  popup: {
    position: 'absolute',
    top: 0,
    flexDirection: 'row',
    backgroundColor: accessory.popup,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: accessory.popupBorder,
    overflow: 'hidden',
    shadowColor: accessory.shadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 10,
    elevation: 12,
    zIndex: 1000,
  },
  popupOption: {
    width: OPTION_WIDTH,
    height: OPTION_HEIGHT,
    justifyContent: 'center',
    alignItems: 'center',
  },
  popupOptionDivider: {
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: accessory.border,
  },
  popupLabel: {
    color: accessory.keyText,
  },
});
