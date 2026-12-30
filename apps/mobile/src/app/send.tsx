import { audience, audiences, classLabel, get, number, splitIds, type To } from "@vidya/shared";
import { useMutation } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import Send from "lucide-react-native/icons/send";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { api } from "@/api";
import { useClasses } from "@/classes";
import { c } from "@/colors";
import { Box, Button, Choice, ErrorLine, Field, Popup, Rise, Screen, T } from "@/ui";
import { TopBar } from "@/TopBar";

/** More classes than this stand in one line that can be pushed */
const MANY = 8;

/** For those who may send messages. The server checks that again. With `section` it was opened from a class. */
export default function SendScreen() {
  const { t } = useTranslation();
  const { section: asked } = useLocalSearchParams<{ section?: string }>();
  const classes = useClasses();
  const [to, setTo] = useState<To>(asked ? "SECTION" : "SCHOOL");
  const [section, setSection] = useState(Number(asked) || undefined);
  const [ids, setIds] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [ask, setAsk] = useState(false);
  const m = useMutation({
    mutationFn: () => get(api.POST("/api/v1/notifications", { body: { title, body, audience: audience(to, ids, section) } })),
    onSettled: () => setAsk(false),
  });
  const list = splitIds(ids);
  const name = (x: To) => t(x === "SCHOOL" ? "notify.all" : `notify.${x}`);
  const unknown = m.data?.unknown.length ? t("notify.unknown", { ids: m.data.unknown.join(", ") }) : null;
  const sections = classes.data?.classes ?? [];
  const chosen = sections.find((x) => x.section_id === section);
  const ready = title.trim() && body.trim() && (to !== "PEOPLE" || list.length > 0) && (to !== "SECTION" || !!chosen);
  const choices = sections.map((x) => <Choice key={x.section_id} text={classLabel(x)} on={x === chosen} onPress={() => { setSection(x.section_id); m.reset(); }} />);
  return (
    <Screen row={<TopBar />} title={t("notify.write")}>
      <Rise at={1}>
        <Box>
          <T kind="small" style={s.label}>{t("notify.to")}</T>
          <View style={s.choices} accessibilityRole="radiogroup">
            {audiences.map((x) => <Choice key={x} text={name(x)} on={to === x} onPress={() => { setTo(x); m.reset(); }} />)}
          </View>
          {to === "SECTION" && (
            <>
              {choices.length > MANY ? <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.wide} contentContainerStyle={s.line} accessibilityRole="radiogroup">{choices}</ScrollView>
                : <View style={s.choices} accessibilityRole="radiogroup">{choices}</View>}
              <ErrorLine error={classes.error} />
              <T kind="small" color={c.muted}>{t("notify.sectionHelp")}</T>
            </>
          )}
          {to === "PEOPLE" && <Field label={t("notify.ids")} help={t("notify.idsHelp")} value={ids} onChangeText={setIds} multiline />}
          <Field label={t("notify.title")} value={title} onChangeText={setTitle} maxLength={150} autoCapitalize="sentences" autoCorrect />
          <Field label={t("notify.body")} value={body} onChangeText={setBody} maxLength={1000} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
          <ErrorLine error={unknown ?? m.error} />
          <Button icon={Send} text={t("notify.send")} onPress={() => ready && setAsk(true)} />
        </Box>
      </Rise>
      <Popup open={ask} title={t("notify.sure")} onClose={() => setAsk(false)}>
        <T>{t("notify.to")}: {to === "SECTION" && chosen ? t("attendance.of", { label: classLabel(chosen) }) : name(to)}{to === "PEOPLE" && ` (${list.join(", ")})`}</T>
        <T>{t("notify.sureText")}</T>
        <Button icon={Send} text={t("notify.send")} busy={m.isPending} onPress={() => m.mutate()} />
        <Button kind="quiet" text={t("app.cancel")} onPress={() => setAsk(false)} />
      </Popup>
      <Popup open={!!m.data?.people} title={t("nav.notifications")} onClose={() => router.back()}>
        <T>{t("notify.sent", { n: number(m.data?.people ?? 0) })}</T>
        <Button text={t("app.done")} onPress={() => router.back()} />
      </Popup>
    </Screen>
  );
}

const s = StyleSheet.create({
  label: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  // To the edges of the box
  wide: { marginHorizontal: -20, flexGrow: 0 },
  line: { gap: 10, paddingHorizontal: 20 },
  long: { minHeight: 130, textAlignVertical: "top" },
});
