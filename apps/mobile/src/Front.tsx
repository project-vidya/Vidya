import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, KeyboardAvoidingView, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Sky } from "./Sky";
import { c } from "./colors";
import { SchoolIcon } from "./SchoolIcon";
import { type School } from "./school";
import { askComputer, forgetComputer, testApp } from "./server";
import { Button, LanguageButton, Rise, T, glass } from "./ui";

export type FrontLook = { /** The keyboard is up. */ typing: boolean; /** A small phone, on which it leaves room for the drawer only. */ tight: boolean; gap: number };

/** The pages before login: the sky, icon and name in it, and a glass drawer that rises with the keyboard. */
export function Front({ school, name, under, children }: { school: School | null; name: string; /** Small, below the name. */ under?: ReactNode; children: (look: FrontLook) => ReactNode }) {
  const { t } = useTranslation();
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  /** Where the keyboard begins, 0 without one. */
  const [keyboard, setKeyboard] = useState(0);
  // Makes room for the drawer, which goes up with the keyboard
  useEffect(() => {
    const on = Keyboard.addListener("keyboardDidShow", (e) => setKeyboard(e.endCoordinates.screenY));
    const off = Keyboard.addListener("keyboardDidHide", () => setKeyboard(0));
    return () => { on.remove(); off.remove(); };
  }, []);
  const typing = keyboard > 0;
  const tight = typing && keyboard - insets.top < 440;
  const gap = tight ? 8 : 14;
  // If even that is too little, the button is what stays above the keyboard
  const showButton = () => { if (typing) page.current?.scrollToEnd({ animated: false }); };
  return (
    <View style={s.fill}>
      <Sky height={height} spot={insets.top + 46} />
      <KeyboardAvoidingView style={s.fill} behavior="padding">
        <ScrollView
          ref={page} onLayout={showButton} onContentSizeChange={showButton}
          keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={[s.page, { paddingTop: insets.top + (tight ? 4 : 10) }]}
        >
          <View style={[s.hero, tight && s.heroTight]}>
            {!typing && <View style={s.language}><LanguageButton /></View>}
            {!typing && <Rise style={s.halo}><SchoolIcon school={school} size={height < 700 ? 76 : 104} style={s.icon} /></Rise>}
            {!tight && <T kind="title" accessibilityRole="header" color={c.white} style={s.name}>{name}</T>}
            {!typing && under}
            {!typing && testApp && !askComputer && <Button kind="quiet" text={t("testApp.change")} onPress={() => void forgetComputer()} />}
          </View>
          <Rise at={1} style={[glass, s.drawer, { gap, paddingTop: tight ? 10 : 24, paddingBottom: tight ? 10 : (typing ? 0 : insets.bottom) + 22 }]}>
            {children({ typing, tight, gap })}
          </Rise>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/** So that white letters can be read on a cloud. */
export const shadow = { textShadowColor: "rgba(0,16,56,0.45)", textShadowRadius: 12, textShadowOffset: { width: 0, height: 2 } };
const s = StyleSheet.create({
  fill: { flex: 1 },
  page: { flexGrow: 1 },
  hero: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 18, paddingHorizontal: 20, paddingVertical: 16 },
  heroTight: { paddingVertical: 0 },
  language: { position: "absolute", left: 20, top: 0, zIndex: 1 },
  halo: { borderRadius: 30, borderCurve: "continuous", boxShadow: "0px 14px 40px rgba(0,0,0,0.35), 0px 0px 0px 2px rgba(255,255,255,0.55)" },
  icon: { borderRadius: 30 },
  name: { textAlign: "center", ...shadow },
  drawer: { paddingHorizontal: 20, borderTopLeftRadius: 38, borderTopRightRadius: 38, borderBottomWidth: 0 },
});
