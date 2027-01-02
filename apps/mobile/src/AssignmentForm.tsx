import { dayText, get, homeworkRecipients, localName, nextSchoolDay, number, ownSubject, type Schema, type SchoolCalendar } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import Check from "lucide-react-native/icons/check";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { HomeworkPhotos } from "./HomeworkPhotos";
import { api } from "./api";
import { useCalendar, useClasses } from "./classes";
import { c } from "./colors";
import { DayField } from "./DayField";
import { Body, LastDay, codeOf, oneKey, useAsk, useAssignment, useNotSaved, usePlaces } from "./homework";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Field, Loading, Popup, Press, Problem, Screen, T } from "./ui";

/** Set a new assignment, or with `id` change one. `section`: the class it was opened from. */
export function AssignmentForm({ id, section }: { id?: number; section?: number }) {
  const { t } = useTranslation();
  const places = usePlaces();
  const one = useAssignment(id ?? 0, !!id);
  const calendar = useCalendar();
  const error = places.error ?? one.error;
  // Without the calendar it works too, only no day has a note
  const ready = places.data && (!id || one.data) && !calendar.isLoading;
  return (
    <Screen row={<TopBar />} title={t(id ? "homework.change" : "homework.new")}>
      {ready ? <Form places={places.data} row={one.data} calendar={calendar.data} section={section} />
        : error ? <Problem error={error} retry={() => { void places.refetch(); if (id) void one.refetch(); }} /> : <Loading />}
    </Screen>
  );
}

function Form({ places, row, calendar, section }: { places: Schema["HomeworkPlaces"]; row?: Schema["HomeworkRow"]; calendar?: SchoolCalendar; section?: number }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const notSaved = useNotSaved();
  const card = useClasses().data?.classes.find((x) => x.section_id === section);
  // The class it was opened from, and the subject when there is only one to set there, or only one they teach there
  const [given] = useState(() => {
    const here = places.sections.find((x) => x.section_id === section);
    const own = ownSubject(card);
    const subject = here?.subject_ids.length === 1 ? here.subject_ids[0] : here?.subject_ids.find((x) => x === own);
    return { subject, sections: here ? [here.section_id] : [] };
  });
  const [subjectId, setSubject] = useState(given.subject);
  const [chosen, setChosen] = useState(given.sections);
  const [title, setTitle] = useState(row?.title ?? "");
  const [body, setBody] = useState(row?.body ?? "");
  const [picked, setPicked] = useState(row?.due_on);
  const [tell, setTell] = useState(false);
  const [missing, setMissing] = useState(false);
  const [photos, setPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [removed, setRemoved] = useState<number[]>([]);
  const [photoError, setPhotoError] = useState<unknown>();
  const keptPhotos = (row?.photo_ids ?? []).filter((photo) => !removed.includes(photo));
  const pickPhotos = async () => {
    try {
      const remaining = 3 - keptPhotos.length - photos.length;
      if (remaining <= 0) return;
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: remaining,
        quality: 0.8, exif: false,
      });
      if (result.canceled) return;
      const next = [...new Map([...photos, ...result.assets].map((photo) => [photo.uri, photo])).values()];
      if (next.length + keptPhotos.length > 3 || next.reduce((size, photo) => size + (photo.fileSize ?? 0), 0) > 5 * 1024 * 1024) {
        setPhotoError(t("error.homework_photo_limit"));
        return;
      }
      m.reset();
      setPhotoError(undefined);
      setPhotos(next);
    } catch (error) {
      setPhotoError(error);
    }
  };
  // What the fields began with, and the newest that this person was shown
  const [began] = useState(row?.version);
  const seen = useRef(began);

  const { subjects, subject, here, required, sections } = homeworkRecipients(places, section, subjectId, chosen);
  const due_on = picked ?? nextSchoolDay(places.today, places.year_ends_on, calendar?.closed);
  const ready = !!title.trim() && (!!row || sections.length > 0);

  const m = useMutation({
    mutationFn: async () => {
      const said = { title, body, due_on };
      if (photos.length) {
        const data = new FormData();
        const homework = row
          ? { ...said, version: seen.current ?? "", remove_photos: removed }
          : { ...said, subject_id: subject!.id, sections: sections.map((x) => x.section_id), tell };
        data.append("homework", JSON.stringify(homework));
        for (const photo of photos) {
          // React Native FormData accepts local image URIs as binary multipart parts.
          data.append("file", { uri: photo.uri, name: "homework.jpg", type: photo.mimeType ?? "image/jpeg" } as unknown as Blob);
        }
        const options = { body: { homework: "", file: [] }, bodySerializer: () => data };
        if (row) return void (await get(api.PUT("/api/v1/homework/{id}/photos", { ...options, params: { path: { id: row.id } } })));
        return get(api.POST("/api/v1/homework/photos", options));
      }
      if (row) return void (await get(api.PUT("/api/v1/homework/{id}", { params: { path: { id: row.id } }, body: { ...said, version: seen.current ?? "", remove_photos: removed } })));
      return get(api.POST("/api/v1/homework", { body: { ...said, subject_id: subject!.id, sections: sections.map((x) => x.section_id), tell } }));
    },
    onError: async (e) => {
      if (!row || codeOf(e) !== "homework_changed") return;
      setPhotos([]);
      setRemoved([]);
      setPhotoError(t("homework.photoConflict"));
      await client.refetchQueries({ queryKey: oneKey(row.id) });
      seen.current = client.getQueryData<Schema["HomeworkDetail"]>(oneKey(row.id))?.version;
    },
    onSettled: () => {
      for (const queryKey of [["homework"], ["classes"]]) void client.invalidateQueries({ queryKey });
    },
  });
  // It is there already when only the first answer was lost
  const saved = m.isSuccess || (!photos.length && codeOf(m.error) === "homework_exists");
  const entered = title !== (row?.title ?? "") || body !== (row?.body ?? "") || picked !== row?.due_on || chosen !== given.sections || subjectId !== given.subject || tell || photos.length > 0 || removed.length > 0;
  const { question, free } = useAsk(!saved && entered, m.isPending);
  // Given here and not above: they are not called once this page is gone, and the answer must not close another one
  const send = () => m.mutate(undefined, {
    onSuccess: () => {
      // How many got a message is said first
      if (tell) return;
      free();
      router.back();
    },
  });
  /** A change after an answer: what the answer said does not hold any more */
  const edit = <V,>(set: (v: V) => void) => (v: V) => { if (m.isPending) return; if (m.isError) m.reset(); setMissing(false); set(v); };
  const toggle = edit((id: number) => setChosen((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id])));

  if (!row && places.today > places.year_ends_on) return <Box><T>{t("homework.yearOver", { day: dayText(places.year_ends_on) })}</T></Box>;
  if (!row && section !== undefined && !subjects.length) return <Box><T>{t("homework.noSection")}</T></Box>;
  return (
    <>
      {row && row.version !== began && (
        <Box>
          <T kind="strong">{t("homework.nowIs")}</T>
          <T>{row.title}</T>
          {row.body && <Body text={row.body} fold />}
          <LastDay on={row.due_on} />
        </Box>
      )}
      <Box>
        {row ? <T kind="strong">{t("attendance.of", { label: `${row.class_name}-${row.section_name}` })}, {localName({ name: row.subject, name_hi: row.subject_hi })}</T> : (
          <>
            <T kind="small" style={s.strong}>{t("homework.subject")}</T>
            <View style={s.choices} accessibilityRole="radiogroup">
              {subjects.map((x) => <Choice key={x.id} text={localName(x)} on={x === subject} onPress={() => edit(setSubject)(x.id)} />)}
            </View>
            {!subjects.length && <T>{t("homework.noPlace")}</T>}
            {(required || here.length > 0) && <T kind="small" style={s.strong}>{t("homework.classes")}</T>}
            {required && <T kind="strong">{required.class_name}-{required.section_name}</T>}
            <View style={s.choices}>
              {here.filter((x) => x !== required).map((x) => <Choice key={x.section_id} many text={`${x.class_name}-${x.section_name}`} on={sections.includes(x)} onPress={() => toggle(x.section_id)} />)}
            </View>
          </>
        )}
      </Box>
      <Box>
        <Field label={t("homework.title")} value={title} onChangeText={edit(setTitle)} maxLength={150} autoCapitalize="sentences" autoCorrect />
        <Field label={t("homework.text")} help={t("homework.textHelp")} value={body} onChangeText={edit(setBody)} maxLength={2000} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
        <DayField label={t("homework.lastDay")} on={due_on} today={places.today} first={places.today} last={places.year_ends_on} calendar={calendar} choose={edit(setPicked)} />
      </Box>
      <Box>
        <T kind="strong">{t("homework.photos")}</T>
        <T>{t("homework.photoHelp")}</T>
        {row && <HomeworkPhotos id={row.id} photos={keptPhotos} />}
        {keptPhotos.map((photo, index) => <Button key={photo} kind="link" text={t("homework.removePhoto", { n: index + 1 })} onPress={() => edit(setRemoved)([...removed, photo])} />)}
        {photos.map((photo, index) => (
          <View key={photo.uri}>
            <Image source={{ uri: photo.uri }} contentFit="contain" cachePolicy="none" style={{ width: "100%", height: 180 }} accessibilityLabel={t("homework.photoAlt", { n: keptPhotos.length + index + 1 })} />
            <Button kind="link" text={t("homework.removePhoto", { n: keptPhotos.length + index + 1 })} onPress={() => edit(setPhotos)(photos.filter((_, at) => at !== index))} />
          </View>
        ))}
        {!m.isPending && photos.length + keptPhotos.length < 3 && <Button kind="quiet" text={t("homework.addPhotos")} onPress={() => void pickPhotos()} />}
        <ErrorLine error={photoError} />
      </Box>
      {!row && <Tell on={tell} onPress={() => edit(setTell)(!tell)} />}
      <ErrorLine error={missing ? t("homework.missing") : notSaved(m.error)} />
      <Button icon={Check} text={t(row ? "app.save" : tell ? "homework.setTell" : "homework.set")} busy={m.isPending} onPress={() => (ready ? send() : setMissing(true))} />
      <Popup open={m.isSuccess && tell} title={t("homework.isSet")} onClose={() => router.back()}>
        <T>{t("homework.told", { n: number(m.data?.told ?? 0) })}</T>
        <Button text={t("app.done")} onPress={() => router.back()} />
      </Popup>
      {question}
    </>
  );
}

/** Off by default: with eight assignments a day the message about an absent child would be lost among them. */
function Tell({ on, onPress }: { on: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Press accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={onPress} style={s.tell}>
      <View style={[s.tick, on && s.ticked]}>{on && <Check size={20} strokeWidth={3} color={c.white} />}</View>
      <View style={s.fill}>
        <T kind="strong">{t("homework.tell")}</T>
        <T kind="small" color={c.muted}>{t("homework.tellText")}</T>
      </View>
    </Press>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  long: { minHeight: 130, textAlignVertical: "top" },
  tell: { flexDirection: "row", gap: 14, paddingHorizontal: 6 },
  tick: { width: 32, height: 32, borderRadius: 10, borderCurve: "continuous", borderWidth: 2, borderColor: c.field, alignItems: "center", justifyContent: "center" },
  ticked: { backgroundColor: c.ink, borderColor: c.ink },
});
