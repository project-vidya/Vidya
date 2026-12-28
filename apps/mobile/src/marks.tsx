import { number, type HomeworkCheck, type Mark } from "@vidya/shared";
import Check from "lucide-react-native/icons/check";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import X from "lucide-react-native/icons/x";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { c } from "./colors";
import { IconButton, T, black } from "./ui";

/** The letter of a mark. Absent is the black one; every mark also has its word next to it or in the legend, so colour alone says nothing. */
export function Sign({ mark, size = 40, turned }: { mark: Mark | null; size?: number; /** On something black */ turned?: boolean }) {
  const { t } = useTranslation();
  const full = (mark === "ABSENT") !== !!turned;
  const look = mark === null ? s.none : mark === "PRESENT" ? s.present : mark === "ABSENT" ? s.absent : s.other;
  return (
    <View style={[s.sign, { width: size, height: size, borderRadius: size * 0.32 }, look, turned && s.turned]} importantForAccessibility="no-hide-descendants">
      <T color={full ? c.white : c.ink} style={{ fontSize: size * 0.42, lineHeight: size * 0.62, fontWeight: "700" }}>{t(`attendance.sign.${mark ?? "NONE"}`)}</T>
    </View>
  );
}

const checks = { CHECKED: [Check, "present"], REDO: [RotateCcw, "other"], NOT_DONE: [X, "absent"] } as const;
/** The same for an assignment, with a drawing in place of the letter. Nothing noted yet is an empty one. */
export function CheckSign({ check, size = 40, turned }: { check: HomeworkCheck | null; size?: number; turned?: boolean }) {
  const [Icon, look] = check ? checks[check] : [null, "none" as const];
  return (
    <View style={[s.sign, { width: size, height: size, borderRadius: size * 0.32 }, s[look], turned && s.turned]} importantForAccessibility="no-hide-descendants">
      {Icon && <Icon size={size * 0.56} strokeWidth={2.8} color={(look === "absent") !== !!turned ? c.white : c.ink} />}
    </View>
  );
}

/** One child of a class. The whole line can be pressed, the dots have the rest. No light or shadow here, there can be 80 of them. */
export function ChildLine({ roll, name, small, word, sign, dark, other, onPress, onMore }: {
  roll?: number | null; name: string; small?: string; word: string; sign: ReactNode; dark?: boolean; /** What the dots say */ other: string; onPress?: () => void; onMore?: () => void;
}) {
  const color = dark ? c.white : c.ink;
  return (
    <View style={[s.child, dark && s.dark]}>
      <Pressable
        style={s.press} disabled={!onPress} onPress={onPress}
        accessibilityRole={onPress && "button"} accessibilityLabel={[`${roll ?? ""} ${name}`, word, small].filter(Boolean).join(", ")}
      >
        <T kind="strong" color={color} style={s.roll}>{roll ?? ""}</T>
        <View style={s.fill}>
          <T kind="strong" color={color} numberOfLines={2}>{name}</T>
          {!!small && <T kind="small" color={dark ? c.line : c.muted} numberOfLines={2}>{small}</T>}
        </View>
        <View style={s.mark}>
          {sign}
          <T kind="small" color={color} numberOfLines={1} adjustsFontSizeToFit style={s.word}>{word}</T>
        </View>
      </Pressable>
      {onMore && (
        <Pressable style={s.dots} accessibilityRole="button" accessibilityLabel={other} onPress={onMore}>
          <Ellipsis size={26} color={color} />
        </Pressable>
      )}
    </View>
  );
}

/** Always in sight: a number, and what can be done or was done. */
export function Bar({ n, text, children }: { n: number; text: string; children: ReactNode }) {
  return (
    <View style={[black, s.bar]}>
      <View accessible accessibilityLiveRegion="polite" style={s.count}>
        <T kind="number" color={c.white} style={s.big}>{number(n)}</T>
        <T kind="small" color={c.white}>{text}</T>
      </View>
      <View style={s.fill}>{children}</View>
    </View>
  );
}

/** An arrow on each side: the day or month in the middle. Without `onBefore` or `onAfter` there is nothing on that side. */
export function Stepper({ before, after, onBefore, onAfter, children }: { before: string; after: string; onBefore?: () => void; onAfter?: () => void; children: ReactNode }) {
  return (
    <View style={s.stepper}>
      <View style={s.side}>{onBefore && <IconButton look="black" icon={ChevronLeft} label={before} onPress={onBefore} />}</View>
      <View style={s.middle} accessibilityLiveRegion="polite">{children}</View>
      <View style={s.side}>{onAfter && <IconButton look="black" icon={ChevronRight} label={after} onPress={onAfter} />}</View>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  sign: { alignItems: "center", justifyContent: "center", borderCurve: "continuous", backgroundColor: c.white },
  none: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  present: { borderWidth: 1.5, borderColor: c.field },
  absent: { backgroundColor: c.ink },
  other: { borderWidth: 3, borderColor: c.ink },
  turned: { backgroundColor: c.white },
  child: { flexDirection: "row", borderRadius: 22, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.line, backgroundColor: c.white, minHeight: 66 },
  dark: { backgroundColor: c.ink, borderColor: c.ink },
  press: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingVertical: 6 },
  roll: { minWidth: 28, textAlign: "center" },
  mark: { width: 76, alignItems: "center", paddingRight: 2 },
  word: { fontSize: 12, lineHeight: 18, fontWeight: "600" },
  dots: { width: 52, alignItems: "center", justifyContent: "center" },
  bar: { borderRadius: 34, padding: 12, paddingLeft: 22, flexDirection: "row", alignItems: "center", gap: 18 },
  count: { alignItems: "center" },
  big: { fontSize: 28, lineHeight: 36 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  side: { width: 50, height: 50 },
  middle: { flex: 1, alignItems: "center" },
});
