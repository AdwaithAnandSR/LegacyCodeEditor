import { useEffect, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import {
  KeyboardAvoidingView,
  KeyboardController,
} from "react-native-keyboard-controller";

export interface SaveNameModalProps {
  visible: boolean;
  title: string;
  initialName: string;
  label?: string;
  hint?: string;
  placeholder?: string;
  confirmLabel?: string;
  submitting?: boolean;
  destination?: string;
  onChangeDestination?: () => void;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}

export function SaveNameModal({
  visible,
  title,
  initialName,
  label = "File name",
  hint = "Files are saved in the app's documents folder. Use Export / Share to send a copy to another app or location.",
  placeholder = "untitled",
  confirmLabel = "Save",
  submitting = false,
  destination,
  onChangeDestination,
  onCancel,
  onSubmit,
}: SaveNameModalProps) {
  const [name, setName] = useState(initialName);
  const inputRef = useRef<TextInputInstance | null>(null);

  useEffect(() => {
    if (!visible) return;
    return () => {
      void KeyboardController.dismiss();
    };
  }, [visible]);

  const trimmed = name.trim();
  const canSubmit = trimmed.length > 0 && !submitting;

  const handleCancel = () => {
    if (submitting) return;
    void KeyboardController.dismiss();
    onCancel();
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    void KeyboardController.dismiss();
    onSubmit(trimmed);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onShow={() => inputRef.current?.focus()}
      onRequestClose={handleCancel}
    >
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <Pressable style={styles.backdrop} onPress={handleCancel}>
          <Pressable style={styles.dialog} onPress={(event) => event.stopPropagation()}>
            <Text style={styles.title}>{title}</Text>
            {destination !== undefined && onChangeDestination ? (
              <>
                <Text style={styles.label}>Save to</Text>
                <Pressable
                  style={[
                    styles.destinationButton,
                    submitting && styles.disabledButton,
                  ]}
                  onPress={onChangeDestination}
                  disabled={submitting}
                  accessibilityRole="button"
                  accessibilityLabel={`Save location: ${destination}. Change location`}
                >
                  <Text
                    style={styles.destinationValue}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {destination}
                  </Text>
                  <Text style={styles.destinationChange}>Change</Text>
                </Pressable>
              </>
            ) : null}
            <Text style={styles.label}>{label}</Text>
            <TextInput
              ref={inputRef}
              style={styles.input}
              value={name}
              onChangeText={setName}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!submitting}
              selectTextOnFocus
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
              placeholder={placeholder}
              placeholderTextColor="#6B6B6B"
              accessibilityLabel={label}
            />
            <Text style={styles.hint}>{hint}</Text>
            <View style={styles.actions}>
              <Pressable
                style={[styles.button, styles.secondaryButton]}
                onPress={handleCancel}
                disabled={submitting}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryLabel}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[
                  styles.button,
                  styles.primaryButton,
                  !canSubmit && styles.disabledButton,
                ]}
                onPress={handleSubmit}
                disabled={!canSubmit}
                accessibilityRole="button"
              >
                <Text style={styles.primaryLabel}>{confirmLabel}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.6)",
    justifyContent: "center",
    padding: 24,
  },
  dialog: {
    backgroundColor: "#252526",
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3C3C3C",
    padding: 18,
  },
  title: {
    color: "#EEEEEE",
    fontSize: 17,
    fontWeight: "600",
    marginBottom: 14,
  },
  label: {
    color: "#A0A0A0",
    fontSize: 12,
    marginBottom: 6,
  },
  destinationButton: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1E1E1E",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#4A4A4A",
    borderRadius: 7,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  destinationValue: {
    flex: 1,
    color: "#EEEEEE",
    fontSize: 14,
    marginRight: 10,
  },
  destinationChange: {
    color: "#4FA3E8",
    fontSize: 13,
    fontWeight: "600",
  },
  input: {
    backgroundColor: "#1E1E1E",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#4A4A4A",
    borderRadius: 7,
    color: "#EEEEEE",
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  hint: {
    color: "#8C8C8C",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 10,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    marginTop: 18,
  },
  button: {
    borderRadius: 7,
    paddingHorizontal: 16,
    paddingVertical: 9,
    minWidth: 78,
    alignItems: "center",
  },
  secondaryButton: {
    backgroundColor: "#333337",
  },
  primaryButton: {
    backgroundColor: "#0E7AD4",
  },
  disabledButton: {
    opacity: 0.45,
  },
  secondaryLabel: {
    color: "#D4D4D4",
    fontSize: 14,
    fontWeight: "600",
  },
  primaryLabel: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "600",
  },
});
