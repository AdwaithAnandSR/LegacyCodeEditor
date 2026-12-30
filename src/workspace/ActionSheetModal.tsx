import { useEffect } from "react";
import { Modal, Pressable, StyleSheet, Text } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

export interface ActionSheetItem {
  label: string;
  onPress: () => void;
  destructive?: boolean;
}

export interface ActionSheetModalProps {
  visible: boolean;
  title?: string;
  actions: ActionSheetItem[];
  onClose: () => void;
}

export function ActionSheetModal({ visible, title, actions, onClose }: ActionSheetModalProps) {
  useEffect(() => {
    if (visible) {
      void KeyboardController.dismiss();
    }
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(event) => event.stopPropagation()}>
          {title ? <Text style={styles.title}>{title}</Text> : null}
          {actions.map((action, index) => (
            <Pressable
              key={`${index}:${action.label}`}
              style={styles.row}
              onPress={action.onPress}
              accessibilityRole="button"
            >
              <Text style={[styles.rowLabel, action.destructive && styles.destructive]}>
                {action.label}
              </Text>
            </Pressable>
          ))}
          <Pressable style={[styles.row, styles.cancelRow]} onPress={onClose} accessibilityRole="button">
            <Text style={styles.cancelLabel}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#252526",
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3C3C3C",
    paddingTop: 10,
    paddingBottom: 20,
    paddingHorizontal: 12,
  },
  title: {
    color: "#A0A0A0",
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 6,
  },
  row: {
    paddingHorizontal: 12,
    paddingVertical: 13,
    borderRadius: 8,
  },
  rowLabel: {
    color: "#EEEEEE",
    fontSize: 16,
  },
  destructive: {
    color: "#F48771",
  },
  cancelRow: {
    marginTop: 6,
    backgroundColor: "#333337",
    alignItems: "center",
  },
  cancelLabel: {
    color: "#D4D4D4",
    fontSize: 15,
    fontWeight: "600",
  },
});
