import { Failure, errorText, number } from "@vidya/shared";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import Languages from "lucide-react-native/icons/languages";
import Sparkle from "lucide-react-native/icons/sparkle";
import WifiOff from "lucide-react-native/icons/wifi-off";
import type { LucideIcon } from "lucide-react-native";
import { useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Modal, Pressable, RefreshControl, StyleSheet, Text, TextInput, View,
  type ImageSourcePropType, type ImageStyle, type PressableProps, type ScrollViewProps, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewProps, type ViewStyle,
} from "react-native";
import Animated, { css, useAnimatedRef, useAnimatedStyle, useDerivedValue, useReducedMotion, useScrollOffset, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { c } from "./colors";
import { forgetComputer, testApp } from "./server";
import { setLanguage } from "./i18n";
import { Sky } from "./Sky";

type Kind = "title" | "heading" | "number" | "strong" | "body" | "small";
const sizes: Record<Kind, TextStyle> = {
  title: { fontFamily: "Amita", fontSize: 32, lineHeight: 54, fontWeight: "700" },
  heading: { fontSize: 20, lineHeight: 31, fontWeight: "700", letterSpacing: -0.3 },
  number: { fontSize: 22, lineHeight: 32, fontWeight: "700" },
  strong: { fontSize: 17, lineHeight: 26, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 24 },
  small: { fontSize: 14, lineHeight: 21 },
};
/** All text. Poppins and Amita, for titles, have Latin and Hindi letters. */
export function T({ kind = "body", color = c.ink, style, ...p }: TextProps & { kind?: Kind; color?: string }) {
  return <Text {...p} style={[s.font, sizes[kind], { color }, style]} />;
}

/** Name of a part, with a small star and a line that fades out. */
export function Heading({ children }: { children: string }) {
  return (
    <View style={s.heading}>
      <T kind="heading" accessibilityRole="header" style={s.shrink}>{children}</T>
      <Sparkle size={13} color={c.ink} fill={c.ink} />
      <View style={s.line} />
    </View>
  );
}

/** Room between the edge of the page and its first part */
const TOP = 26;
/**
 * The living sky on top, a white page with round corners below. A page opens right under the line of buttons, `row`, and has its
 * `title` inside. Only the home page has `hello`: a greeting and a name in the sky. When somebody scrolls, the page slides up
 * over all of it and pushes the buttons away; scrolling back brings them again.
 * `bar` always stays in sight at the bottom, above the page.
 * `first` begins the page and learns how much of it is already past the top: a canvas is not cut off there by itself.
 */
export function Screen({ row, title, hello, first, bar, children, ...p }: ScrollViewProps & {
  row?: ReactNode; title?: string; bar?: ReactNode; hello?: readonly [greeting: string, name: string]; first?: (gone: SharedValue<number>) => ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const [fixed, setFixed] = useState(row ? 70 : 20);
  const [covered, setCovered] = useState(hello ? 114 : 0);
  const [room, setRoom] = useState(0);
  const [barHeight, setBarHeight] = useState(0);
  const height = fixed + covered;
  const page = useAnimatedRef<Animated.ScrollView>();
  const offset = useScrollOffset(page);
  const gone = useDerivedValue(() => offset.value - height - TOP);
  const pushed = useAnimatedStyle(() => {
    const by = Math.max(0, offset.value - covered);
    return { transform: [{ translateY: -by }], opacity: Math.max(0, 1 - by / (fixed * 0.4)) };
  });
  return (
    <View style={[s.sky, { paddingTop: insets.top }]}>
      <Sky height={insets.top + height + 40} spot={hello ? insets.top + height - 48 : -160} />
      <KeyboardAvoidingView style={s.fill} behavior="padding">
        {hello && (
          <View style={[s.hello, { top: fixed }]} onLayout={(e) => setCovered(e.nativeEvent.layout.height)}>
            <T color={c.white} style={[s.onSky, s.sub]}>{hello[0]}</T>
            <T kind="title" color={c.white} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={s.onSky}>{hello[1]}</T>
          </View>
        )}
        <Comes how="up" ms={hello ? 0 : 420} style={s.body} onLayout={(e) => setRoom(e.nativeEvent.layout.height)}>
          <Animated.ScrollView
            ref={page} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} {...p}
            // So high that a short page can slide up too
            contentContainerStyle={{ minHeight: room + height }}
          >
            <View style={{ height }} />
            <View style={[s.page, { paddingBottom: (bar ? barHeight : insets.bottom) + 28 }]}>
              {title && <T kind="title" accessibilityRole="header">{title}</T>}
              {first?.(gone)}
              {children}
            </View>
          </Animated.ScrollView>
          {bar && <View style={[s.bar, { paddingBottom: insets.bottom + 10 }]} pointerEvents="box-none" onLayout={(e) => setBarHeight(e.nativeEvent.layout.height)}>{bar}</View>}
        </Comes>
        {row && <Animated.View style={[s.topRow, pushed]} pointerEvents="box-none" onLayout={(e) => setFixed(e.nativeEvent.layout.height)}>{row}</Animated.View>}
      </KeyboardAvoidingView>
    </View>
  );
}

/** Pulling a page down loads it again. The sign turns only for that, not when the page loads by itself. */
export function usePull(load: () => Promise<unknown>) {
  const [pulled, setPulled] = useState(false);
  const refresh = async () => {
    setPulled(true);
    await load();
    setPulled(false);
  };
  return <RefreshControl refreshing={pulled} onRefresh={() => void refresh()} colors={[c.white]} progressBackgroundColor={c.ink} tintColor={c.white} />;
}

const comes = {
  rise: css.keyframes({ from: { opacity: 0, transform: [{ translateY: 25 }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } }),
  up: css.keyframes({ from: { transform: [{ translateY: "110%" }] }, to: { transform: [{ translateY: "0%" }] } }),
  right: css.keyframes({ from: { transform: [{ translateX: "-100%" }] }, to: { transform: [{ translateX: "0%" }] } }),
};
/**
 * A part that moves to its place when it appears.
 * Not with `entering`: if the page changes meanwhile, such as when the keyboard goes, such a part can stay invisible.
 */
export function Comes({ how, ms, after = 0, style, ...p }: ViewProps & { how: keyof typeof comes; ms: number; after?: number }) {
  const still = useReducedMotion() || !ms;
  return (
    <Animated.View
      {...p}
      style={[style, !still && { animationName: comes[how], animationDuration: ms, animationDelay: after, animationFillMode: "backwards", animationTimingFunction: "ease-out" }]}
    />
  );
}

/** Parts of a screen float in one after the other: `at` is the place in the row. */
export function Rise({ at = 0, children, style }: { at?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <Comes how="rise" ms={500} after={at * 70} style={style}>{children}</Comes>;
}

/** A white card. */
export function Box({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.paper, s.box, style]}>{children}</View>;
}

/** Everything that can be pressed gives way a little under the finger. */
export function Press({ style, box, ...p }: Omit<PressableProps, "style"> & { style?: StyleProp<ViewStyle>; box?: ViewStyle }) {
  const [down, setDown] = useState(false);
  return (
    <Animated.View style={[box, { transform: [{ scale: down ? 0.96 : 1 }], transitionProperty: "transform", transitionDuration: 160 }]}>
      <Pressable accessibilityRole="button" {...p} onPressIn={() => setDown(true)} onPressOut={() => setDown(false)} style={style} />
    </Animated.View>
  );
}

const shift = (x: `${number}%`) => ({ transform: [{ translateX: x }, { skewX: "-20deg" as const }] });
/**
 * A strip of light that crosses its parent once when it appears. The parent must cut off what is outside.
 * Not again and again: then the phone draws the whole page all the time.
 */
export function Shine() {
  if (useReducedMotion()) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[s.shine, {
        animationName: { "0%": shift("-130%"), "100%": shift("330%") },
        animationDuration: "1.8s", animationDelay: "0.6s", animationFillMode: "both", animationTimingFunction: "ease-in-out",
      }]}
    />
  );
}

export function Button({ text, icon: Icon, kind = "main", busy, onPress }: {
  text: string; icon?: LucideIcon; kind?: "main" | "quiet" | "danger" | "link"; busy?: boolean; onPress: () => void;
}) {
  const color = kind === "main" || kind === "danger" ? c.white : c.ink;
  return (
    <Press accessibilityState={{ busy, disabled: busy }} disabled={busy} onPress={onPress} style={[s.button, kind === "main" ? black : s[kind]]}>
      {kind === "main" && !busy && <Shine />}
      {busy ? <ActivityIndicator color={color} /> : Icon && <Icon size={20} color={color} />}
      <T kind="strong" color={color} style={s.center}>{text}</T>
    </Press>
  );
}

/** Glass for the sky, black for a map, white for something black. `count`: a white number at the edge. */
export function IconButton({ icon: Icon, label, count = 0, look = "glass", onPress }: {
  icon: LucideIcon; label: string; count?: number; look?: "glass" | "black" | "white"; onPress: () => void;
}) {
  return (
    <View style={s.start}>
      <Press accessibilityLabel={label} onPress={onPress} hitSlop={6} style={[look === "glass" ? glass : look === "black" ? black : s.white, s.round]}>
        <Icon size={22} color={look === "white" ? c.ink : c.white} />
      </Press>
      {count > 0 && <View style={s.count} pointerEvents="none"><T kind="small" style={s.countText}>{count > 99 ? "99+" : number(count)}</T></View>}
    </View>
  );
}

/** Icon in soft rings of light. */
export function Halo({ icon: Icon, size = 40 }: { icon: LucideIcon; size?: number }) {
  const ring = (n: number): ViewStyle => ({ width: size + n, height: size + n, borderRadius: (size + n) / 2 });
  return (
    <View style={[s.ring, ring(26)]}>
      <View style={[s.ring, ring(12)]}>
        <View style={[black, s.core, ring(0)]}><Icon size={size * 0.52} color={c.white} /></View>
      </View>
    </View>
  );
}

/** A small drawing from `icons`. */
export const Picture = ({ of, style }: { of: ImageSourcePropType; style?: StyleProp<ImageStyle> }) =>
  <Image source={of} style={[s.picture, style]} accessibilityIgnoresInvertColors />;

/** Blocks in two columns, one high and one low in turn. */
export function Blocks({ children }: { children: ReactNode[] }) {
  if (children.length === 1) return children;
  return (
    <View style={s.blocks}>
      {[0, 1].map((side) => <View key={side} style={s.column}>{children.filter((_, i) => i % 2 === side)}</View>)}
    </View>
  );
}

/** One block: a name or number, and an icon in the corner. `at` is its place in `Blocks`. */
export function Block({ icon, at, strong, children }: { icon: ImageSourcePropType; at: number; strong?: boolean; children: ReactNode }) {
  return (
    <Rise at={at + 1}>
      <View style={[s.paper, s.block, { minHeight: at % 4 === 0 || at % 4 === 3 ? 150 : 118 }, strong && black]} accessible>
        {children}
        <Picture of={icon} style={s.corner} />
      </View>
    </Rise>
  );
}

/** A big card to press. */
export function Card({ icon, text, small, onPress }: { icon: ImageSourcePropType; text: string; small?: string; onPress: () => void }) {
  return (
    <View style={s.grow}>
      <Press onPress={onPress} style={[s.paper, s.card]}>
        <T kind="strong">{text}</T>
        {small && <T kind="small" color={c.muted}>{small}</T>}
        <Picture of={icon} style={s.corner} />
      </Press>
    </View>
  );
}

/** One part of the app on the home screen. A big one is black. Without `onPress` it only shows. */
export function Tile({ icon, text, small, big, onPress }: { icon: ImageSourcePropType; text: string; small?: string; big?: boolean; onPress?: () => void }) {
  const color = big ? c.white : c.ink;
  const inside = (
    <>
      <Picture of={icon} />
      <T kind={big ? "strong" : "small"} color={color} style={s.tileText}>{text}</T>
      {small && <T kind="small" color={big ? c.line : c.muted}>{small}</T>}
    </>
  );
  const look = [s.paper, s.tile, big && black];
  return <View style={big ? s.half : s.third}>{onPress ? <Press onPress={onPress} box={s.grow} style={look}>{inside}</Press> : <View style={look} accessible>{inside}</View>}</View>;
}

/** One of several, of which one is chosen. `many`: more than one can be. */
export function Choice({ text, on, many, onPress }: { text: string; on: boolean; many?: boolean; onPress: () => void }) {
  return (
    <Press accessibilityRole={many ? "checkbox" : "radio"} accessibilityState={{ checked: on }} onPress={onPress}>
      {/* A new key: Android keeps square corners when a view only gets its gradient later */}
      <View key={String(on)} style={[s.choice, on ? black : s.quiet]}><T kind="strong" color={on ? c.white : c.ink} style={s.choiceText}>{text}</T></View>
    </Press>
  );
}

/** One line of a list like in the iPhone settings. Put several in a `Rows`. */
export function Row({ icon: Icon, text, danger, busy, onPress }: { icon: LucideIcon; text: string; danger?: boolean; busy?: boolean; onPress: () => void }) {
  return (
    <Press accessibilityState={{ busy, disabled: busy }} disabled={busy} onPress={onPress} style={s.row}>
      <View style={[black, s.rowIcon, danger && s.danger]}><Icon size={19} color={c.white} /></View>
      <T kind="strong" color={danger ? c.red : c.ink} style={s.grow}>{text}</T>
      {busy ? <ActivityIndicator color={c.ink} /> : <ChevronRight size={20} color={c.muted} />}
    </Press>
  );
}
export function Rows({ children }: { children: ReactNode }) {
  return <View style={[s.paper, s.rows]}>{children}</View>;
}

/** `glass`: for the sky, see-through with this icon, and the name inside instead of above. */
export function Field({ label, help, secret, glass: Sign, ref, ...p }: TextInputProps & { label: string; help?: string; secret?: boolean; glass?: LucideIcon; ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const { t } = useTranslation();
  const [focus, setFocus] = useState(false);
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  const color = Sign ? c.white : c.ink;
  return (
    <View style={s.fieldBox}>
      {!Sign && <T kind="small" style={s.label}>{label}</T>}
      <View style={[s.input, focus && s.inputFocus, Sign && s.inputGlass, Sign && focus && s.inputGlassFocus]}>
        {Sign && <Sign size={21} color={c.white} style={s.sign} />}
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          accessibilityHint={help}
          autoCapitalize="none"
          autoCorrect={false}
          cursorColor={color}
          selectionHandleColor={color}
          keyboardAppearance="light"
          secureTextEntry={secret && !shown}
          {...(Sign && { placeholder: label, placeholderTextColor: "rgba(255,255,255,0.82)" })}
          {...p}
          style={[s.font, s.inputText, { color }, p.style]}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
        />
        {secret && (
          <Pressable accessibilityRole="button" accessibilityLabel={shown ? t("login.hide") : t("login.show")} onPress={() => setShown(!shown)} style={s.eye}>
            <Icon size={22} color={Sign ? c.white : c.muted} />
          </Pressable>
        )}
      </View>
      {help && !Sign && <T kind="small" color={c.muted}>{help}</T>}
    </View>
  );
}

export function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>
      <CircleAlert size={20} color={c.red} />
      <T kind="strong" color={c.red} style={s.grow}>{typeof error === "string" ? error : errorText(error)}</T>
    </View>
  );
}

export function Problem({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  const Icon = error instanceof Failure && error.code === "offline" ? WifiOff : CircleAlert;
  return (
    <View style={s.middle} accessibilityRole="alert">
      <Icon size={44} color={c.red} />
      <T kind="heading" style={s.center}>{errorText(error)}</T>
      <Button kind="quiet" text={t("app.retry")} onPress={retry} />
      {testApp && <Button kind="quiet" text={t("testApp.change")} onPress={() => void forgetComputer()} />}
    </View>
  );
}

export const Loading = () => <View style={s.middle}><ActivityIndicator color={c.ink} size="large" /></View>;

/** A sheet from the bottom, for small questions and choices. */
export function Popup({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const { bottom } = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={s.shade}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={t("app.close")} onPress={onClose} />
        <Comes how="up" ms={380} style={[s.sheet, { marginBottom: bottom + 12 }]} accessibilityViewIsModal>
          <View style={s.grip} />
          <Heading>{title}</Heading>
          {children}
        </Comes>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function LanguageButton({ row }: { row?: boolean }) {
  const { t, i18n } = useTranslation();
  const change = () => setLanguage(i18n.language === "hi" ? "en" : "hi");
  return row ? <Row icon={Languages} text={t("app.language")} onPress={change} /> : <IconButton icon={Languages} label={t("app.language")} onPress={change} />;
}

/** Black glass for buttons: dark, a shine from the top left, a bright edge. No real blur, it is slow on cheap phones. */
export const black: ViewStyle = {
  backgroundColor: "rgba(10,12,17,0.94)", borderWidth: 1, borderColor: "rgba(255,255,255,0.22)", borderCurve: "continuous",
  backgroundImage: "linear-gradient(155deg, rgba(255,255,255,0.32), rgba(255,255,255,0.02) 48%, rgba(255,255,255,0.13))",
  boxShadow: "inset 0px 1px 0px rgba(255,255,255,0.35), 0px 8px 20px rgba(10,12,17,0.22)",
};

/** For the sky: see-through */
export const glass: ViewStyle = {
  backgroundColor: "rgba(10,12,17,0.45)", borderWidth: 1, borderColor: "rgba(255,255,255,0.38)", borderCurve: "continuous",
  backgroundImage: "linear-gradient(155deg, rgba(255,255,255,0.34), rgba(255,255,255,0.03) 55%, rgba(255,255,255,0.14))",
  boxShadow: "inset 0px 1px 0px rgba(255,255,255,0.35)",
};

const s = StyleSheet.create({
  font: { fontFamily: "Poppins" },
  sub: { fontSize: 18, lineHeight: 28, fontWeight: "500" },
  fill: { flex: 1 },
  grow: { flex: 1 },
  start: { alignSelf: "flex-start" },
  shrink: { flexShrink: 1 },
  topRow: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 10 },
  // Behind a page that slides up, until the sky has its first picture
  sky: { flex: 1, backgroundColor: c.ink },
  hello: { position: "absolute", left: 0, right: 0, paddingLeft: 20, paddingRight: 104, paddingTop: 6, paddingBottom: 18 },
  onSky: { textShadowColor: "rgba(0,16,56,0.45)", textShadowRadius: 12, textShadowOffset: { width: 0, height: 2 } },
  // Keeps the corners round while the page runs under the line of buttons
  body: { flex: 1, overflow: "hidden", borderTopLeftRadius: 38, borderTopRightRadius: 38, borderCurve: "continuous" },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 12 },
  page: { flexGrow: 1, gap: 26, padding: 20, paddingTop: TOP, borderTopLeftRadius: 38, borderTopRightRadius: 38, borderCurve: "continuous", backgroundColor: c.page },
  heading: { flexDirection: "row", alignItems: "center", gap: 10 },
  line: { flex: 1, height: 1.5, minWidth: 20, backgroundImage: `linear-gradient(90deg, ${c.field}, ${c.page})` },
  paper: { backgroundColor: c.white, borderCurve: "continuous", borderWidth: 1, borderColor: c.line, boxShadow: "0px 8px 24px rgba(10,12,17,0.07)" },
  box: { borderRadius: 30, padding: 20, gap: 14 },
  button: { minHeight: 56, borderRadius: 28, paddingHorizontal: 24, paddingVertical: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, overflow: "hidden" },
  quiet: { backgroundColor: c.white, borderWidth: 1.5, borderColor: c.line },
  danger: { backgroundColor: c.red },
  link: { minHeight: 48 },
  center: { textAlign: "center", flexShrink: 1 },
  white: { backgroundColor: c.white },
  round: { width: 50, height: 50, borderRadius: 25, alignItems: "center", justifyContent: "center" },
  count: { position: "absolute", right: -5, top: -5, minWidth: 24, height: 24, borderRadius: 12, paddingHorizontal: 6, alignItems: "center", justifyContent: "center", backgroundColor: c.white, boxShadow: "0px 2px 6px rgba(0,0,0,0.35)" },
  countText: { fontSize: 12, lineHeight: 18, fontWeight: "700" },
  choice: { minHeight: 48, borderRadius: 24, paddingHorizontal: 18, justifyContent: "center" },
  choiceText: { fontSize: 15, lineHeight: 23 },
  rows: { borderRadius: 30, paddingVertical: 8 },
  row: { minHeight: 60, paddingHorizontal: 16, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 14 },
  rowIcon: { width: 36, height: 36, borderRadius: 12, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  ring: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(10,12,17,0.05)" },
  core: { alignItems: "center", justifyContent: "center" },
  blocks: { flexDirection: "row", gap: 12 },
  column: { flex: 1, gap: 12 },
  block: { borderRadius: 28, padding: 18, overflow: "hidden" },
  // A third of the line, a big one half of it
  third: { flexGrow: 1, flexBasis: "30%" },
  half: { flexGrow: 1, flexBasis: "45%" },
  tile: { flexGrow: 1, borderRadius: 26, minHeight: 116, paddingHorizontal: 6, paddingVertical: 14, alignItems: "center", justifyContent: "center", gap: 8 },
  tileText: { textAlign: "center", fontWeight: "700" },
  card: { borderRadius: 28, padding: 18, minHeight: 112, overflow: "hidden" },
  picture: { width: 44, height: 44 },
  corner: { position: "absolute", right: 14, bottom: 14 },
  fieldBox: { gap: 7 },
  label: { fontWeight: "600" },
  input: { flexDirection: "row", alignItems: "center", minHeight: 58, borderRadius: 20, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.field, backgroundColor: c.white },
  inputFocus: { borderColor: c.ink, boxShadow: "0px 0px 0px 4px rgba(10,12,17,0.10)" },
  inputGlass: { borderRadius: 29, borderColor: "rgba(255,255,255,0.45)", backgroundColor: "rgba(255,255,255,0.14)", backgroundImage: "linear-gradient(155deg, rgba(255,255,255,0.22), rgba(255,255,255,0.02) 60%)" },
  inputGlassFocus: { borderColor: c.white, boxShadow: "0px 0px 0px 4px rgba(255,255,255,0.16)" },
  sign: { marginLeft: 20 },
  inputText: { flex: 1, fontSize: 17, color: c.ink, paddingHorizontal: 18, paddingVertical: 12 },
  eye: { width: 54, height: 54, alignItems: "center", justifyContent: "center" },
  error: { flexDirection: "row", gap: 8 },
  shade: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 12, backgroundColor: "rgba(0,0,0,0.6)" },
  sheet: { backgroundColor: c.page, borderRadius: 38, borderCurve: "continuous", padding: 24, paddingTop: 12, gap: 16 },
  grip: { alignSelf: "center", width: 40, height: 5, borderRadius: 3, backgroundColor: c.field, marginBottom: 4 },
  shine: { position: "absolute", top: -20, bottom: -20, left: 0, width: "40%", backgroundImage: "linear-gradient(90deg, rgba(255,255,255,0), rgba(255,255,255,0.28), rgba(255,255,255,0))" },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", gap: 18, padding: 32, backgroundColor: c.page },
});
