import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import type { EditorDocument } from "./documentStore";

export interface DocumentTabsProps {
  documents: EditorDocument[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
}

export function DocumentTabs({
  documents,
  activeId,
  onSelect,
  onClose,
  onNew,
}: DocumentTabsProps) {
  return (
    <View style={styles.strip}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {documents.map((doc) => {
          const active = doc.id === activeId;
          return (
            <Pressable
              key={doc.id}
              style={[styles.tab, active && styles.activeTab]}
              onPress={() => onSelect(doc.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${doc.title}${doc.isDirty ? ", unsaved changes" : ""}`}
            >
              <Text
                style={[styles.tabTitle, active && styles.activeTabTitle]}
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {doc.title}
              </Text>
              {doc.isDirty ? <View style={styles.dirtyDot} /> : null}
              <Pressable
                onPress={(event) => {
                  event.stopPropagation();
                  onClose(doc.id);
                }}
                hitSlop={8}
                style={styles.closeButton}
                accessibilityRole="button"
                accessibilityLabel={`Close ${doc.title}`}
              >
                <Text style={styles.closeLabel}>×</Text>
              </Pressable>
            </Pressable>
          );
        })}
        <Pressable
          style={styles.newTabButton}
          onPress={onNew}
          accessibilityRole="button"
          accessibilityLabel="New file"
        >
          <Text style={styles.newTabLabel}>＋</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    backgroundColor: "#252526",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#333",
    height: 36,
  },
  content: {
    alignItems: "stretch",
    paddingHorizontal: 4,
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: 176,
    minWidth: 92,
    paddingLeft: 10,
    paddingRight: 4,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: "#333",
    borderTopWidth: 2,
    borderTopColor: "transparent",
  },
  activeTab: {
    backgroundColor: "#1E1E1E",
    borderTopColor: "#0E7AD4",
  },
  tabTitle: {
    color: "#9A9A9A",
    fontSize: 12,
    flexShrink: 1,
  },
  activeTabTitle: {
    color: "#E6E6E6",
  },
  dirtyDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#E5C07B",
    marginLeft: 5,
  },
  closeButton: {
    width: 22,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 2,
    borderRadius: 4,
  },
  closeLabel: {
    color: "#9A9A9A",
    fontSize: 16,
    lineHeight: 18,
  },
  newTabButton: {
    width: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  newTabLabel: {
    color: "#C8C8C8",
    fontSize: 18,
    lineHeight: 20,
  },
});
