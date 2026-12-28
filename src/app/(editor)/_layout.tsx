import { useWindowDimensions } from "react-native";
import { Drawer } from "expo-router/drawer";

import { WorkspaceExplorer } from "@/workspace/WorkspaceExplorer";

export default function EditorLayout() {
  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(340, Math.max(280, Math.round(width * 0.84)));

  return (
    <Drawer
      screenOptions={{
        headerShown: false,
        drawerType: "front",
        drawerStyle: {
          backgroundColor: "#252526",
          width: drawerWidth,
        },
        overlayColor: "rgba(0, 0, 0, 0.55)",
        sceneStyle: { backgroundColor: "#1E1E1E" },
        swipeEdgeWidth: 28,
        swipeMinDistance: 60,
      }}
      drawerContent={(props) => <WorkspaceExplorer {...props} />}
    >
      <Drawer.Screen name="index" options={{ title: "Editor" }} />
    </Drawer>
  );
}
