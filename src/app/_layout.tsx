import { useEffect } from "react";
import { Stack } from "expo-router";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { configureReanimatedLogger } from "react-native-reanimated";

import { workspaceSession } from "@/workspace/workspaceSession";

// React 19's dev build marks commit-phase effects and event handlers with an
// owner fiber, which Reanimated's strict logger reports as render-phase shared
// value access. The editor intentionally drives shared values imperatively
// from effects and JS event callbacks, so disable only strict-mode warnings.
configureReanimatedLogger({ strict: false });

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
