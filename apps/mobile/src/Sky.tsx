import { Canvas, Fill, Shader, Skia } from "@shopify/react-native-skia";
import { useIsFocused } from "expo-router";
import { useEffect } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { useDerivedValue, useFrameCallback, useReducedMotion, useSharedValue } from "react-native-reanimated";
import { c } from "./colors";
import { sky } from "./sky-shader";

const effect = Skia.RuntimeEffect.Make(sky)!;

/** `spot`: how far down the sun or the planet is. */
export function Sky({ height, spot }: { height: number; spot: number }) {
  const { width } = useWindowDimensions();
  const still = useReducedMotion();
  const focused = useIsFocused();
  const time = useSharedValue(40);
  const frame = useFrameCallback(({ timestamp }) => {
    // The same clock on every screen, 20 pictures a second: enough for clouds, and easy on the battery
    const now = (timestamp / 1000) % 3600;
    if (Math.abs(now - time.value) >= 0.048) time.value = now;
  }, false);
  useEffect(() => frame.setActive(focused && !still), [frame, focused, still]);
  const uniforms = useDerivedValue(() => {
    const d = new Date();
    return { size: [width, height], spot: [width - 66, spot], time: time.value, hour: d.getHours() + d.getMinutes() / 60 };
  });
  return (
    <View style={[s.sky, { height }]} pointerEvents="none">
      {/* `opaque`: the phone does not draw the whole page again for every picture of the sky */}
      <Canvas opaque style={StyleSheet.absoluteFill}>
        <Fill><Shader source={effect} uniforms={uniforms} /></Fill>
      </Canvas>
      {/* An opaque canvas lies behind the page. Android remembers where nothing stands in front of it, and is not told when a part
          of the page moves there, such as the login when the keyboard goes: then that part stays invisible. This layer,
          which nobody can see, stands in front of it everywhere */}
      <View style={[StyleSheet.absoluteFill, s.layer]} />
    </View>
  );
}

const s = StyleSheet.create({
  sky: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: c.ink },
  // Not 0: Android would leave it out
  layer: { backgroundColor: "rgba(0,0,0,0.005)" },
});
