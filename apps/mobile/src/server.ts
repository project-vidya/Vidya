import Constants from "expo-constants";

/**
 * Where the server is. The app of the stores has its address built in. The test app gets its code from your computer
 * (`docker compose up`), so the server is on that same computer. Built by `npm run app`, the phone reaches it through
 * the cable or Wireless debugging (adb reverse).
 */
const computer = __DEV__ ? Constants.expoConfig?.hostUri?.split(":")[0] : undefined;
export const server = process.env.EXPO_PUBLIC_API_URL ?? `http://${computer ?? "127.0.0.1"}:8900`;
