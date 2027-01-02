import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { ExpoConfig } from "expo/config";
import { AndroidConfig, withAndroidManifest } from "expo/config-plugins";

// SCHOOL picks the folder in schools/: its name, colour, icon and app ID go into this one app.
// `vidya` is the app for all schools: it has no code, people type the one of their school
const folder = `./schools/${process.env.SCHOOL ?? "vidya"}`;
type School = Omit<typeof import("./schools/demo-abc/school.json"), "code"> & { code: string | null };
const read = (dir: string) => JSON.parse(readFileSync(`${__dirname}/${dir}/school.json`, "utf8")) as School;
const school = read(folder);

// A mistake here would only show on the phones of parents, so the build stops instead
function wrong(s: School): string | undefined {
  if (s.code !== null && !/^[A-Z0-9]{2,20}$/.test(s.code)) return "code: capital letters and digits, as in the owner panel, or null in the app for all schools";
  if (!s.name.trim() || !s.appName.trim() || s.appName.length > 30) return "name, and appName with at most 30 letters";
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(s.appId)) return "appId: small letters with dots, such as in.myschool.app";
  if (readdirSync(`${__dirname}/schools`).filter((d) => read(`schools/${d}`).appId === s.appId).length > 1) return "appId: another school already has it";
  if (!/^#[0-9a-fA-F]{6}$/.test(s.color)) return "color: such as #7A1F2B";
  // How bright the colour is for the eye. White on it needs a contrast of 4.5 (WCAG)
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(s.color.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  if (1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 4.5) return "color: too light, white cannot be read on it";
  if (!["icon.png", "mark.png"].every((f) => existsSync(`${__dirname}/${folder}/${f}`))) return "icon.png and mark.png are needed";
}
const mistake = wrong(school);
if (mistake) throw Error(`${folder}/school.json, ${mistake}`);
const local = process.env.LOCAL === "1";
/** The app to test with on your own phone: it gets its code from your computer and shows changes at once. It can be there beside the real one. */
const test = process.env.TEST_APP === "1";
const appId = test ? `${school.appId}.test` : school.appId;
if (!local && process.env.EAS_BUILD && !process.env.EXPO_PUBLIC_API_URL?.startsWith("https://"))
  throw Error("Set EXPO_PUBLIC_API_URL to your https:// server");

/** Without a key Google shows an empty map, so then the app takes the free one, see src/BusMap.tsx */
const google = process.env.GOOGLE_MAPS_KEY;

const googleServices = process.env.GOOGLE_SERVICES_JSON;
const pushDemo = process.env.PUSH_DEMO === "1";
if (googleServices && pushDemo) throw Error("Choose Firebase or PUSH_DEMO for this app build");
const googleServicesFile = googleServices && resolve(__dirname, googleServices);
if (googleServicesFile) {
  const firebase = JSON.parse(readFileSync(googleServicesFile, "utf8")) as {
    client?: { client_info?: { android_client_info?: { package_name?: string } } }[];
  };
  if (!firebase.client?.some((client) => client.client_info?.android_client_info?.package_name === appId))
    throw Error("GOOGLE_SERVICES_JSON must include the Android app package " + appId);
}

const poppins = (name: string) => `../../node_modules/@expo-google-fonts/poppins/${name}/Poppins_${name}.ttf`;
/** For names and titles. It has English and Hindi letters. */
const amita = "../../node_modules/@expo-google-fonts/amita/700Bold/Amita_700Bold.ttf";
const fonts = { "400Regular": 400, "500Medium": 500, "600SemiBold": 600, "700Bold": 700 };

const config: ExpoConfig = {
  name: test ? `${school.appName} Test` : school.appName,
  slug: "school-app",
  version: "0.1.0",
  scheme: appId,
  orientation: "portrait",
  userInterfaceStyle: "light",
  backgroundColor: "#FFFFFF",
  icon: `${folder}/icon.png`,
  extra: { google: !!google, push: pushDemo ? "demo" : googleServicesFile ? "fcm" : undefined },
  android: {
    config: google ? { googleMaps: { apiKey: google } } : undefined,
    package: appId,
    googleServicesFile: googleServicesFile || undefined,
    adaptiveIcon: { foregroundImage: `${folder}/mark.png`, monochromeImage: `${folder}/mark.png`, backgroundColor: school.color },
    // Children's data and logins must not end up in somebody's cloud backup
    allowBackup: false,
    blockedPermissions: [
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.USE_BIOMETRIC",
      "android.permission.USE_FINGERPRINT",
    ],
  },
  ios: { bundleIdentifier: appId, config: { usesNonExemptEncryption: false } },
  plugins: [
    "expo-router",
    ["expo-font", {
      android: { fonts: [{ fontFamily: "Poppins", fontDefinitions: Object.entries(fonts).map(([name, weight]) => ({ path: poppins(name), weight })) }, { fontFamily: "Amita", fontDefinitions: [{ path: amita, weight: 700 }] }] },
      ios: { fonts: [...Object.keys(fonts).map(poppins), amita] },
    }],
    ["expo-image-picker", { photosPermission: "Choose photos to attach to homework.", cameraPermission: false, microphonePermission: false }],
    // Android gets its Firebase configuration above. Keep the inbox poll for every build.
    ["expo-notifications", { icon: `${folder}/mark.png`, color: "#0A0C11", enableRemoteNotifications: false }],
    "expo-background-task",
    // For the bus driver only, while a trip runs. "While using the app" is enough, the phone shows it all the time
    ["expo-location", {
      locationWhenInUsePermission: "Parents see where the school bus is while the driver runs a trip.",
      locationAlwaysPermission: false,
      locationAlwaysAndWhenInUsePermission: false,
      motionUsagePermission: false,
      locationFullAccuracyPermission: false,
      isIosBackgroundLocationEnabled: true,
      isAndroidForegroundServiceEnabled: true,
      androidForegroundServiceIcon: `${folder}/mark.png`,
    }],
    "@maplibre/maplibre-react-native",
    "expo-maps",
    ["expo-secure-store", { faceIDPermission: false }],
    ["expo-splash-screen", { image: `${folder}/mark.png`, imageWidth: 200, backgroundColor: school.color }],
    // Plain http only for the server on your own computer. The other one makes the file of the test app smaller
    ["expo-build-properties", { android: { usesCleartextTraffic: local || test, useLegacyPackaging: test } }],
    // Its button would float over every page. Shaking the phone opens the same menu
    ...(test ? [["expo-dev-client", { toolsButton: false }] as [string, object]] : []),
  ],
};

/** That menu also comes up by itself at the first start, and explains itself to developers. */
const withoutMenu = (c: ExpoConfig) =>
  withAndroidManifest(c, (m) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(m.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "EXDevMenuShowsAtLaunch", "false");
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "EXDevMenuIsOnboardingFinished", "true");
    return m;
  });
export default test ? withoutMenu(config) : config;
