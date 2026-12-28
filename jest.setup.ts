jest.mock("react-native-nitro-modules", () => ({
  NitroModules: {
    createHybridObject: jest.fn(() => {
      throw new Error("NitroModules is unavailable in Jest; mock the native module instead.");
    }),
  },
}));
