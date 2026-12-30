#!/usr/bin/env bash
# Builds the Android app and puts it on the connected phone, where it uses the server on this computer.
# npm run app: the app for all schools. npm run app -- demo-xyz: the own app of that school.  --build-only makes the APK without a phone.
set -euo pipefail
cd "$(dirname "$0")/../apps/mobile"
school=vidya only=
for a in "$@"; do [ "$a" = --build-only ] && only=1 || school=$a; done
[ -f "schools/$school/school.json" ] || { echo "No folder apps/mobile/schools/$school"; exit 1; }
export SCHOOL=$school LOCAL=1 EXPO_NO_TELEMETRY=1 CI=1 ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}" NODE_ENV=production
# Google Maps works only with a key. Only this one line of .env goes into the app, never the secrets
export GOOGLE_MAPS_KEY="${GOOGLE_MAPS_KEY:-$(sed -n 's/^GOOGLE_MAPS_KEY=//p' ../../.env 2>/dev/null)}"

# --clean: the name, icon and app ID of another school must not stay behind
npx expo prebuild -p android --clean --no-install
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a --console=plain -q)
mkdir -p ../../.data/apps
apk=$(realpath ../../.data/apps)/$school.apk
cp android/app/build/outputs/apk/release/app-release.apk "$apk"
echo "Ready: $apk ($(du -h "$apk" | cut -f1))"
[ -z "$only" ] || exit 0

adb=$ANDROID_HOME/platform-tools/adb
phone=$($adb devices | awk '$2=="device"{print $1; exit}')
[ -n "$phone" ] || { echo "No phone. Turn on Wireless debugging, connect it, and run this again."; exit 1; }
$adb -s "$phone" install -r "$apk"
$adb -s "$phone" reverse tcp:8900 tcp:8900
$adb -s "$phone" shell monkey -p "$(node -p "require('./schools/$school/school.json').appId")" 1 >/dev/null
echo "Open on the phone. The server must be running: npm run dev"
