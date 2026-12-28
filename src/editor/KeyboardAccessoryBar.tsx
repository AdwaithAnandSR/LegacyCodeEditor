import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  LayoutAnimation,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import {
  useKeyboardState,
  useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';
import { SwipeButton } from './SwipeButton';
import { EDITOR_THEME } from './theme';
import type { EditorStateManager } from './EditorStateManager';

export type AccessoryVisibilityMode = 'two' | 'one' | 'hidden';

export const ACCESSORY_ROW_HEIGHT = 44;
export const ACCESSORY_BUTTON_HEIGHT = 36;
export const VISIBLE_ITEMS_PER_ROW = 5;
export const HORIZONTAL_PADDING = 10;
export const ITEM_GAP = 6;

const { accessory } = EDITOR_THEME;
const OVERLAY_HEADROOM = 48;

export interface AccessoryButtonActionContext {
  stateManager: EditorStateManager;
  insertText: (text: string) => void;
  insertPair: (open: string, close: string) => void;
  isShiftActive: boolean;
  setIsShiftActive: React.Dispatch<React.SetStateAction<boolean>>;
  isCtrlActive: boolean;
  setIsCtrlActive: React.Dispatch<React.SetStateAction<boolean>>;
}

export interface SimpleButtonItemConfig {
  id: string;
  type: 'button';
  label: string;
  onPress: (ctx: AccessoryButtonActionContext) => void;
  isActive?: (ctx: AccessoryButtonActionContext) => boolean;
}

export interface SwipeButtonItemConfig {
  id: string;
  type: 'swipe';
  label: string;
  onTap: (ctx: AccessoryButtonActionContext) => void;
  options: {
    label: string;
    onSelect: (ctx: AccessoryButtonActionContext) => void;
  }[];
}

export interface SeparatorItemConfig {
  id: string;
  type: 'separator';
}

export type AccessoryItemConfig =
  | SimpleButtonItemConfig
  | SwipeButtonItemConfig
  | SeparatorItemConfig;

// ── Factories for easy customisation ──────────────────────────────────────────

export const createInsertButton = (
  id: string,
  label: string,
  textToInsert = label
): SimpleButtonItemConfig => ({
  id,
  type: 'button',
  label,
  onPress: ({ insertText }) => insertText(textToInsert),
});

export const createPairSwipeButton = (
  id: string,
  label: string,
  open: string,
  close: string,
  extraOptions?: { label: string; text?: string }[]
): SwipeButtonItemConfig => ({
  id,
  type: 'swipe',
  label,
  onTap: ({ insertPair }) => insertPair(open, close),
  options: [
    { label: open, onSelect: ({ insertText }) => insertText(open) },
    { label: close, onSelect: ({ insertText }) => insertText(close) },
    ...(extraOptions?.map((opt) => ({
      label: opt.label,
      onSelect: ({ insertText }: AccessoryButtonActionContext) =>
        insertText(opt.text ?? opt.label),
    })) ?? []),
  ],
});

// ── Catalog of Available Buttons ──────────────────────────────────────────────

export const ACCESSORY_CATALOG: Record<string, AccessoryItemConfig> = {
  // Modifier & History Controls (Row 1 priority)
  ctrl: {
    id: 'ctrl',
    type: 'button',
    label: 'Ctrl',
    onPress: ({ setIsCtrlActive }) => setIsCtrlActive((prev) => !prev),
    isActive: ({ isCtrlActive }) => isCtrlActive,
  },
  shift: {
    id: 'shift',
    type: 'button',
    label: 'Shift',
    onPress: ({ setIsShiftActive }) => setIsShiftActive((prev) => !prev),
    isActive: ({ isShiftActive }) => isShiftActive,
  },
  tab: {
    id: 'tab',
    type: 'button',
    label: 'Tab',
    onPress: ({ stateManager, isShiftActive, setIsShiftActive }) => {
      if (isShiftActive) {
        stateManager.outdent();
        setIsShiftActive(false);
      } else {
        stateManager.indent();
      }
    },
  },
  undo: {
    id: 'undo',
    type: 'button',
    label: 'Undo',
    onPress: ({ stateManager }) => stateManager.undo(),
  },
  redo: {
    id: 'redo',
    type: 'button',
    label: 'Redo',
    onPress: ({ stateManager }) => stateManager.redo(),
  },

  // Pair & Symbol Controls (Row 2 defaults)
  parentheses: createPairSwipeButton('parentheses', '()', '(', ')'),
  braces: createPairSwipeButton('braces', '{}', '{', '}'),
  brackets: createPairSwipeButton('brackets', '[]', '[', ']'),
  'double-quotes': {
    id: 'double-quotes',
    type: 'swipe',
    label: '""',
    onTap: ({ insertPair }) => insertPair('"', '"'),
    options: [{ label: '"', onSelect: ({ insertText }) => insertText('"') }],
  },
  'single-quotes': {
    id: 'single-quotes',
    type: 'swipe',
    label: "''",
    onTap: ({ insertPair }) => insertPair("'", "'"),
    options: [{ label: "'", onSelect: ({ insertText }) => insertText("'") }],
  },
  semicolon: createInsertButton('semicolon', ';'),
  equals: createInsertButton('equals', '='),
  arrow: createInsertButton('arrow', '=>'),

  // Extra ready-to-use symbols for customization
  'angle-brackets': createPairSwipeButton('angle-brackets', '<>', '<', '>'),
  backticks: {
    id: 'backticks',
    type: 'swipe',
    label: '``',
    onTap: ({ insertPair }) => insertPair('`', '`'),
    options: [{ label: '`', onSelect: ({ insertText }) => insertText('`') }],
  },
  colon: createInsertButton('colon', ':'),
  dot: createInsertButton('dot', '.'),
  comma: createInsertButton('comma', ','),
  pipe: createInsertButton('pipe', '|'),
  ampersand: createInsertButton('ampersand', '&'),
  exclamation: createInsertButton('exclamation', '!'),
  question: createInsertButton('question', '?'),
  slash: createInsertButton('slash', '/'),
  backslash: createInsertButton('backslash', '\\'),
  plus: createInsertButton('plus', '+'),
  minus: createInsertButton('minus', '-'),
  asterisk: createInsertButton('asterisk', '*'),
  underscore: createInsertButton('underscore', '_'),
  hash: createInsertButton('hash', '#'),
  dollar: createInsertButton('dollar', '$'),
  at: createInsertButton('at', '@'),
  percent: createInsertButton('percent', '%'),
  tilde: createInsertButton('tilde', '~'),
  caret: createInsertButton('caret', '^'),

  // Separators
  'sep-1': { id: 'sep-1', type: 'separator' },
  'sep-2': { id: 'sep-2', type: 'separator' },
};

// ── Default Row Configurations ────────────────────────────────────────────────

export const DEFAULT_ROW_1_ITEMS: (string | AccessoryItemConfig)[] = [
  'ctrl',
  'shift',
  'tab',
  'undo',
  'redo',
];

export const DEFAULT_ROW_2_ITEMS: (string | AccessoryItemConfig)[] = [
  'parentheses',
  'braces',
  'brackets',
  'double-quotes',
  'single-quotes',
  'semicolon',
  'equals',
  'arrow',
];

// ── Minimizing Cycle Steps ───────────────────────────────────────────────────

interface CycleStep {
  mode: AccessoryVisibilityMode;
  direction: 'up' | 'down';
  accessibilityLabel: string;
}

const CYCLE_STEPS: CycleStep[] = [
  { mode: 'two', direction: 'down', accessibilityLabel: 'Minimize to one row' },
  { mode: 'one', direction: 'down', accessibilityLabel: 'Hide keyboard accessory bar' },
  { mode: 'hidden', direction: 'up', accessibilityLabel: 'Show one row of keyboard accessory bar' },
  { mode: 'one', direction: 'up', accessibilityLabel: 'Expand to two rows of keyboard accessory bar' },
];

export interface KeyboardAccessoryBarProps {
  stateManager: EditorStateManager;
  /** Buttons for row 1 (highest priority). IDs from catalog or custom item configs. */
  row1Items?: (string | AccessoryItemConfig)[];
  /** Buttons for row 2. IDs from catalog or custom item configs. */
  row2Items?: (string | AccessoryItemConfig)[];
  /** Additional custom button items to merge into the catalog */
  customCatalog?: Record<string, AccessoryItemConfig>;
  /** Initial visibility mode ('two' | 'one' | 'hidden'). Defaults to 'two'. */
  initialMode?: AccessoryVisibilityMode;
  /** Callback fired whenever the visibility mode changes */
  onModeChange?: (mode: AccessoryVisibilityMode) => void;
  /** Keep the bar visible even when the keyboard is closed. Defaults to false. */
  alwaysVisible?: boolean;
}

export function KeyboardAccessoryBar({
  stateManager,
  row1Items = DEFAULT_ROW_1_ITEMS,
  row2Items = DEFAULT_ROW_2_ITEMS,
  customCatalog,
  initialMode = 'two',
  onModeChange,
  alwaysVisible = false,
}: KeyboardAccessoryBarProps) {
  const [isReady, setIsReady] = useState(false);
  const [isShiftActive, setIsShiftActive] = useState(false);
  const [isCtrlActive, setIsCtrlActive] = useState(false);
  const isShiftActiveRef = useRef(isShiftActive);
  const isCtrlActiveRef = useRef(isCtrlActive);

  useEffect(() => {
    isShiftActiveRef.current = isShiftActive;
    isCtrlActiveRef.current = isCtrlActive;
  }, [isShiftActive, isCtrlActive]);

  useEffect(() => {
    // Defer heavy mounting of SwipeButtons and Reanimated worklets
    // to prevent UI thread starvation and a 30 FPS drop on initial startup.
    const timer = setTimeout(() => {
      setIsReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const { height: keyboardHeight } = useReanimatedKeyboardAnimation();
  const isKeyboardVisible = useKeyboardState((state) => state.isVisible);
  const animatedOverlayStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: keyboardHeight.value }],
  }));

  const { width: windowWidth } = useWindowDimensions();

  // Each row displays up to 5 items:
  // buttonWidth = Math.floor((windowWidth - totalPadding - totalGaps) / 5)
  // Even if a row has fewer items, each item keeps this exact width.
  const itemWidth = useMemo(() => {
    const totalPadding = HORIZONTAL_PADDING * 2;
    const totalGaps = ITEM_GAP * (VISIBLE_ITEMS_PER_ROW - 1);
    const availableWidth = Math.max(0, windowWidth - totalPadding - totalGaps);
    return Math.floor(availableWidth / VISIBLE_ITEMS_PER_ROW);
  }, [windowWidth]);

  // Initialize cycle index based on initialMode
  const initialIndex = initialMode === 'one' ? 1 : initialMode === 'hidden' ? 2 : 0;

  const [cycleIndex, setCycleIndex] = useState(initialIndex);

  const mergedCatalog = useMemo(
    () => (customCatalog ? { ...ACCESSORY_CATALOG, ...customCatalog } : ACCESSORY_CATALOG),
    [customCatalog],
  );

  const resolvedRow1 = useMemo(
    () =>
      row1Items
        .map((item) => (typeof item === 'string' ? mergedCatalog[item] : item))
        .filter((item): item is AccessoryItemConfig => Boolean(item)),
    [row1Items, mergedCatalog],
  );

  const resolvedRow2 = useMemo(
    () =>
      row2Items
        .map((item) => (typeof item === 'string' ? mergedCatalog[item] : item))
        .filter((item): item is AccessoryItemConfig => Boolean(item)),
    [row2Items, mergedCatalog],
  );

  const getActionContext = useCallback(
    (): AccessoryButtonActionContext => ({
      stateManager,
      insertText: (text: string) => stateManager.insertAtCursor(text),
      insertPair: (open: string, close: string) => stateManager.insertPair(open, close),
      isShiftActive: isShiftActiveRef.current,
      setIsShiftActive,
      isCtrlActive: isCtrlActiveRef.current,
      setIsCtrlActive,
    }),
    [stateManager],
  );

  const cycleVisibility = useCallback(() => {
    const nextIndex = (cycleIndex + 1) % CYCLE_STEPS.length;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setCycleIndex(nextIndex);
    onModeChange?.(CYCLE_STEPS[nextIndex].mode);
  }, [cycleIndex, onModeChange]);

  const currentStep = CYCLE_STEPS[cycleIndex];
  const mode = currentStep.mode;
  const visibleRows = mode === 'two' ? 2 : mode === 'one' ? 1 : 0;
  const barHeight = visibleRows * ACCESSORY_ROW_HEIGHT;

  if (!alwaysVisible && !isKeyboardVisible) {
    return null;
  }

  return (
    <>
      {/* In-flow spacer so EditorCanvas flex layout adapts and resizes properly */}
      {barHeight > 0 && <View style={{ height: barHeight }} />}

      {/* Floating overlay container to avoid hit-test clipping on iOS/Android */}
      <Animated.View
        style={[
          styles.floatingOverlay,
          { height: barHeight + OVERLAY_HEADROOM },
          animatedOverlayStyle,
        ]}
        pointerEvents="box-none"
      >
        {/* Capsule handle showing current row count and next expand/collapse direction */}
        <Pressable
          style={({ pressed }) => [
            styles.handle,
            { bottom: barHeight > 0 ? barHeight + 8 : 12 },
            pressed && styles.handlePressed,
          ]}
          onPress={cycleVisibility}
          accessibilityRole="button"
          accessibilityLabel={currentStep.accessibilityLabel}
          accessibilityState={{ expanded: mode !== 'hidden' }}
          hitSlop={{ top: 10, bottom: 10, left: 12, right: 12 }}
        >
          <View style={styles.handleRows} pointerEvents="none">
            <View
              style={[styles.handleRow, visibleRows < 1 && styles.handleRowDim]}
            />
            <View
              style={[styles.handleRow, visibleRows < 2 && styles.handleRowDim]}
            />
          </View>
          <View style={styles.handleChevronWrap} pointerEvents="none">
            <View
              style={[
                styles.handleChevron,
                currentStep.direction === 'up'
                  ? styles.handleChevronUp
                  : styles.handleChevronDown,
              ]}
            />
          </View>
        </Pressable>

        {/* Accessory dock */}
        {isReady && barHeight > 0 && (
          <View style={[styles.barContainer, { height: barHeight }]}>
            <AccessoryRow
              items={resolvedRow1}
              itemWidth={itemWidth}
              getActionContext={getActionContext}
              isShiftActive={isShiftActive}
              isCtrlActive={isCtrlActive}
            />
            {mode === 'two' && (
              <AccessoryRow
                items={resolvedRow2}
                itemWidth={itemWidth}
                getActionContext={getActionContext}
                isShiftActive={isShiftActive}
                isCtrlActive={isCtrlActive}
                secondary
              />
            )}
          </View>
        )}
      </Animated.View>
    </>
  );
}

function AccessoryRow({
  items,
  itemWidth,
  getActionContext,
  isShiftActive,
  isCtrlActive,
  secondary = false,
}: {
  items: AccessoryItemConfig[];
  itemWidth: number;
  getActionContext: () => AccessoryButtonActionContext;
  isShiftActive: boolean;
  isCtrlActive: boolean;
  secondary?: boolean;
}) {
  return (
    <View style={[styles.rowWrapper, secondary && styles.rowWrapperSecondary]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        bounces={false}
        overScrollMode="never"
        style={styles.rowScrollView}
        contentContainerStyle={styles.rowScrollContent}
      >
        {items.map((item) => (
          <AccessoryItemView
            key={item.id}
            item={item}
            itemWidth={itemWidth}
            getActionContext={getActionContext}
            isShiftActive={isShiftActive}
            isCtrlActive={isCtrlActive}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function AccessoryItemView({
  item,
  itemWidth,
  getActionContext,
  isShiftActive,
  isCtrlActive,
}: {
  item: AccessoryItemConfig;
  itemWidth: number;
  getActionContext: () => AccessoryButtonActionContext;
  isShiftActive: boolean;
  isCtrlActive: boolean;
}) {
  if (item.type === 'separator') {
    return <View style={styles.separator} />;
  }

  if (item.type === 'swipe') {
    return (
      <AccessorySwipeItem
        item={item}
        itemWidth={itemWidth}
        getActionContext={getActionContext}
      />
    );
  }

  const active =
    item.id === 'shift'
      ? isShiftActive
      : item.id === 'ctrl'
        ? isCtrlActive
        : item.isActive
          ? item.isActive(getActionContext())
          : false;

  return (
    <AccessorySimpleItem
      item={item}
      itemWidth={itemWidth}
      getActionContext={getActionContext}
      isActive={active}
    />
  );
}

function AccessorySwipeItem({
  item,
  itemWidth,
  getActionContext,
}: {
  item: SwipeButtonItemConfig;
  itemWidth: number;
  getActionContext: () => AccessoryButtonActionContext;
}) {
  const onTap = useCallback(() => {
    item.onTap(getActionContext());
  }, [item, getActionContext]);

  const options = useMemo(
    () =>
      item.options.map((opt) => ({
        label: opt.label,
        onSelect: () => opt.onSelect(getActionContext()),
      })),
    [item, getActionContext],
  );

  return (
    <SwipeButton
      label={item.label}
      width={itemWidth}
      onTap={onTap}
      options={options}
    />
  );
}

function AccessorySimpleItem({
  item,
  itemWidth,
  getActionContext,
  isActive,
}: {
  item: SimpleButtonItemConfig;
  itemWidth: number;
  getActionContext: () => AccessoryButtonActionContext;
  isActive: boolean;
}) {
  const onPress = useCallback(() => {
    item.onPress(getActionContext());
  }, [item, getActionContext]);

  return (
    <SimpleButton
      label={item.label}
      width={itemWidth}
      onPress={onPress}
      isActive={isActive}
    />
  );
}

function usesSymbolTypography(label: string): boolean {
  return !/[A-Za-z]{2,}/.test(label);
}

export function SimpleButton({
  label,
  onPress,
  isActive,
  width,
}: {
  label: string;
  onPress: () => void;
  isActive?: boolean;
  width?: number;
}) {
  const symbolLabel = usesSymbolTypography(label);

  return (
    <Pressable
      style={({ pressed }) => [
        styles.button,
        width !== undefined && { width, minWidth: width },
        isActive && styles.buttonActive,
        pressed && (isActive ? styles.buttonActivePressed : styles.buttonPressed),
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={isActive ? { selected: true } : undefined}
      hitSlop={{ top: 4, bottom: 4 }}
    >
      <Text
        style={[
          styles.label,
          symbolLabel ? styles.symbolLabel : styles.commandLabel,
          isActive && styles.labelActive,
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  floatingOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'visible',
    zIndex: 99,
  },
  handle: {
    position: 'absolute',
    right: 10,
    height: 26,
    paddingHorizontal: 11,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: accessory.handle,
    borderWidth: 1,
    borderColor: accessory.handleBorder,
    shadowColor: accessory.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.4,
    shadowRadius: 4,
    elevation: 8,
    zIndex: 20,
  },
  handlePressed: {
    backgroundColor: accessory.handlePressed,
  },
  handleRows: {
    width: 10,
    height: 8,
    justifyContent: 'space-between',
  },
  handleRow: {
    height: 2,
    borderRadius: 1,
    backgroundColor: accessory.handleIcon,
  },
  handleRowDim: {
    opacity: 0.3,
  },
  handleChevronWrap: {
    width: 8,
    height: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handleChevron: {
    width: 6,
    height: 6,
    borderRightWidth: 1.5,
    borderBottomWidth: 1.5,
    borderColor: accessory.handleIcon,
  },
  handleChevronDown: {
    transform: [{ rotate: '45deg' }],
    marginTop: -3,
  },
  handleChevronUp: {
    transform: [{ rotate: '-135deg' }],
    marginTop: 3,
  },
  // The dock sits above the handle so swipe option popups are never obscured.
  barContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: accessory.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: accessory.border,
    shadowColor: accessory.shadow,
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 12,
    overflow: 'visible',
    zIndex: 30,
  },
  rowWrapper: {
    height: ACCESSORY_ROW_HEIGHT,
    overflow: 'visible',
    justifyContent: 'center',
  },
  rowWrapperSecondary: {
    backgroundColor: accessory.surfaceAlt,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: accessory.divider,
  },
  rowScrollView: {
    height: ACCESSORY_ROW_HEIGHT,
    flexGrow: 0,
    overflow: 'visible',
  },
  rowScrollContent: {
    paddingHorizontal: HORIZONTAL_PADDING,
    alignItems: 'center',
    flexDirection: 'row',
    height: ACCESSORY_ROW_HEIGHT,
    gap: ITEM_GAP,
    overflow: 'visible',
  },
  button: {
    height: ACCESSORY_BUTTON_HEIGHT,
    paddingHorizontal: 4,
    borderRadius: 10,
    backgroundColor: accessory.key,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: accessory.keyBorder,
  },
  buttonPressed: {
    backgroundColor: accessory.keyPressed,
  },
  buttonActive: {
    backgroundColor: accessory.accent,
    borderColor: accessory.accentBorder,
    shadowColor: accessory.accent,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 3,
  },
  buttonActivePressed: {
    backgroundColor: accessory.accentPressed,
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
  labelActive: {
    color: accessory.keyTextActive,
  },
  separator: {
    width: 1,
    height: 20,
    backgroundColor: accessory.divider,
    marginHorizontal: 1,
  },
});
