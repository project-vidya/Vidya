import { get } from "@vidya/shared";
import { Image } from "expo-image";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api, login } from "./api";
import { server } from "./server";
import { Button, ErrorLine, Popup, T } from "./ui";

/** Homework pages use authenticated images and keep them out of the persistent image cache. */
export function HomeworkPhotos({ id, photos, student }: { id: number; photos: number[]; student?: number }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<unknown>();
  const prefix = student == null ? "homework" : "me/homework";
  const query = student == null ? "" : `?student=${student}`;
  const retry = async () => {
    try {
      await get(api.GET("/api/v1/me"));
      setError(undefined);
      setFailed(false);
      setAttempt((value) => value + 1);
    } catch (err) {
      setError(err);
    }
  };
  if (!photos.length) return null;
  return (
    <View style={s.list}>
      <T kind="strong">{t("homework.photos")}</T>
      {photos.map((photo, index) => (
        <Button key={photo} kind="quiet" text={t("homework.photoAlt", { n: index + 1 })} onPress={() => { setOpened(photo); setFailed(false); setError(undefined); }} />
      ))}
      <Popup open={opened != null} title={t("homework.photos")} onClose={() => setOpened(undefined)}>
        {opened != null && !failed && login.token && (
          <Image
            key={`${opened}:${attempt}`}
            source={{ uri: `${server}/api/v1/${prefix}/${id}/photos/${opened}${query}`, headers: { authorization: `Bearer ${login.token}` } }}
            cachePolicy="none"
            contentFit="contain"
            accessibilityLabel={t("homework.photoAlt", { n: photos.indexOf(opened) + 1 })}
            style={s.photo}
            onError={() => setFailed(true)}
          />
        )}
        {(failed || error != null) && <><ErrorLine error={error ?? t("error.server_error")} /><Button kind="quiet" text={t("app.retry")} onPress={() => void retry()} /></>}
        <Button kind="link" text={t("app.close")} onPress={() => setOpened(undefined)} />
      </Popup>
    </View>
  );
}

const s = StyleSheet.create({
  list: { gap: 8 },
  photo: { width: "100%", height: 420 },
});
