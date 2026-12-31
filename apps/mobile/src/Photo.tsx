import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { login } from "@/api";
import { c } from "@/colors";
import { server } from "@/server";
import { T } from "@/ui";

/** Whose photo: a student by `id`, or somebody who works here by the login. */
export type Whose = { kind: "student" | "staff"; id: number };

/**
 * A photo of a person, round, or the first letter of the name. `photo`: the person's `photo`, so that a new one has a
 * new address. The server gives it only with the login, and it is never kept on the phone: another person may log in
 * here next.
 */
export function Avatar({ whose, photo, name, size = 40 }: { whose: Whose; photo?: number | null; name: string; size?: number }) {
  // Tried again with the next login token: a 401 just before a refresh hides nothing for long
  const [failed, setFailed] = useState<string | null>(null);
  const attempt = `${photo}:${login.token ?? ""}`;
  const round = { width: size, height: size, borderRadius: size / 2 };
  const path = whose.kind === "student" ? `students/${whose.id}` : `staff/${whose.id}`;
  const shows = photo != null && failed !== attempt && !!login.token;
  return (
    <View style={[s.round, round]} accessible={false} importantForAccessibility="no-hide-descendants">
      {shows ? (
        <Image
          source={{ uri: `${server}/api/v1/${path}/photo?${size <= 64 ? "size=small&" : ""}v=${photo}`, headers: { authorization: `Bearer ${login.token}` } }}
          style={round}
          cachePolicy="none"
          contentFit="cover"
          onError={() => setFailed(attempt)}
        />
      ) : (
        <T kind="strong" color={c.white} style={{ fontSize: size * 0.42, lineHeight: size * 0.6 }}>{[...name.trim()][0]?.toUpperCase() ?? ""}</T>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  round: { backgroundColor: c.ink, alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
