import type { Mark } from "@vidya/shared";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { c } from "./colors";
import { IconButton, T } from "./ui";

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
  sign: { alignItems: "center", justifyContent: "center", borderCurve: "continuous", backgroundColor: c.white },
  none: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  present: { borderWidth: 1.5, borderColor: c.field },
  absent: { backgroundColor: c.ink },
  other: { borderWidth: 3, borderColor: c.ink },
  turned: { backgroundColor: c.white },
  stepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  side: { width: 50, height: 50 },
  middle: { flex: 1, alignItems: "center" },
});
