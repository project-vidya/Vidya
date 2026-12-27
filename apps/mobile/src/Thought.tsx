import semibold from "@expo-google-fonts/poppins/600SemiBold/Poppins_600SemiBold.ttf";
import { Canvas, Fill, Group, LinearGradient, Paragraph, Rect, RoundedRect, Skia, rect, rrect, useFonts, vec } from "@shopify/react-native-skia";
import { useIsFocused } from "expo-router";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { useDerivedValue, useFrameCallback, useReducedMotion, useSharedValue, type SharedValue } from "react-native-reanimated";
import { c } from "./colors";
import { T, black } from "./ui";

const GAP = 56;
const HIGH = 50;
const EDGE = 36;
const SPEED = 40;
const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000);

/**
 * One good thought for every day, running from left to right without an end in a long pill of black glass. On its own opaque canvas, like the sky:
 * a moving view made the phone draw the whole page again each time, four times the work.
 */
export function Thought({ gone }: { gone: SharedValue<number> }) {
  const { t } = useTranslation();
  const width = useWindowDimensions().width - 40;
  const still = useReducedMotion();
  const focused = useIsFocused();
  const fonts = useFonts({ Poppins: [semibold] });
  const all = t("thoughts", { returnObjects: true }) as string[];
  const text = all[today() % all.length]!;
  const line = useMemo(() => {
    if (!fonts) return null;
    const p = Skia.ParagraphBuilder.Make({ maxLines: 1 }, fonts).pushStyle({ color: Skia.Color(c.white), fontFamilies: ["Poppins"], fontSize: 16 }).addText(text).build();
    p.layout(5000);
    return p;
  }, [fonts, text]);
  // After one step the picture is the same again
  const step = (line ? Math.ceil(line.getLongestLine()) : 0) + GAP;
  const time = useSharedValue(0);
  const frame = useFrameCallback(({ timestamp }) => {
    const now = timestamp / 1000;
    if (gone.value < HIGH && Math.abs(now - time.value) >= 0.03) time.value = now;
  }, false);
  useEffect(() => frame.setActive(focused && !still), [frame, focused, still]);
  const move = useDerivedValue(() => [{ translateX: ((time.value * SPEED) % step) - step }]);
  const pill = rrect(rect(0, 0, width, HIGH), HIGH / 2, HIGH / 2);
  // Under the buttons it must not show: the page ends there, round like its corners
  const seen = useDerivedValue(() => rrect(rect(-20, Math.max(gone.value, -38), width + 40, 200), 38, 38));
  if (still) return <View style={[black, s.still]}><T kind="strong" color={c.white}>{text}</T></View>;
  return (
    <View style={s.line} accessible accessibilityLabel={text}>
      {/* A view of its own under the page, like the sky: the phone does not draw the whole page again for it */}
      <Canvas android={{ surfaceType: "SurfaceView" }} style={StyleSheet.absoluteFill}>
        <Group clip={seen}>
          <Fill color={c.page} />
          <Group clip={pill}>
            <Rect x={0} y={0} width={width} height={HIGH}>
              <LinearGradient start={vec(0, 0)} end={vec(width * 0.35, HIGH * 2.4)} colors={["#5B5D61", "#15171C", "#0A0C11", "#2A2C31"]} positions={[0, 0.42, 0.62, 1]} />
            </Rect>
            {line && (
              <Group transform={move}>
                {Array.from({ length: Math.ceil(width / step) + 1 }, (_, i) => <Paragraph key={i} paragraph={line} x={i * step} y={(HIGH - line.getHeight()) / 2} width={5000} />)}
              </Group>
            )}
            {/* The words come out of the dark and go back into it */}
            <Rect x={0} y={0} width={EDGE} height={HIGH}><LinearGradient start={vec(8, 0)} end={vec(EDGE, 0)} colors={["#2B2D32", "#2B2D3200"]} /></Rect>
            <Rect x={width - EDGE} y={0} width={EDGE} height={HIGH}><LinearGradient start={vec(width - EDGE, 0)} end={vec(width - 8, 0)} colors={["#1C1E2300", "#1C1E23"]} /></Rect>
          </Group>
          <RoundedRect x={0.75} y={0.75} width={width - 1.5} height={HIGH - 1.5} r={HIGH / 2} style="stroke" strokeWidth={1.5}>
            <LinearGradient start={vec(0, 0)} end={vec(0, HIGH)} colors={["#FFFFFF8C", "#FFFFFF1F"]} />
          </RoundedRect>
        </Group>
      </Canvas>
    </View>
  );
}

const s = StyleSheet.create({
  line: { height: HIGH },
  still: { borderRadius: HIGH / 2, paddingHorizontal: 20, paddingVertical: 11 },
});
