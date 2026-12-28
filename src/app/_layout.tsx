import { useEffect } from "react";
import { Stack } from "expo-router";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { workspaceSession } from "@/workspace/workspaceSession";

export default function RootLayout() {
  useEffect(() => {
    const stopWorkspaceSession = workspaceSession.start();
    return stopWorkspaceSession;
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
