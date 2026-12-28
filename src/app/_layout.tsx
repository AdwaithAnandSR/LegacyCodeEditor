import { useEffect } from "react";
import { Stack } from "expo-router";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { workspaceSession } from "@/workspace/workspaceSession";

export default function RootLayout() {
  useEffect(() => {
    const stopWorkspaceSession = workspaceSession.start();
    return stopWorkspaceSession;
  }, []);

  return (
    <KeyboardProvider>
      <Stack screenOptions={{ headerShown: false }} />
    </KeyboardProvider>
  );
}
