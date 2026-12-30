import icon from "@school/icon.png";
import mark from "@school/mark.png";
import { localName } from "@vidya/shared";
import { Image } from "expo-image";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { c } from "./colors";
import { shared, type School } from "./school";
import { server } from "./server";
import { T } from "./ui";

/** The logo stays on the phone: its address changes with the picture. */
const Logo = ({ logo, style }: { logo: string; style: { width: number; height: number; borderRadius?: number } }) =>
  <Image source={server + logo} style={style} contentFit="contain" cachePolicy="disk" accessible={false} />;

/** Like an icon on the home screen: the logo on the colour of the school, or its first letter without a logo. Without a school, as before login: the icon of the app. */
export function SchoolIcon({ school, size, style }: { school?: School; size: number; style?: StyleProp<ViewStyle> }) {
  const box = { width: size, height: size, borderRadius: size * 0.28 };
  if (!shared || !school) return <Image source={icon} style={[box, style as object]} accessible={false} />;
  return (
    <View style={[s.icon, box, { backgroundColor: school.primary_color }, style]} importantForAccessibility="no-hide-descendants">
      {school.logo
        ? <Logo logo={school.logo} style={{ width: size * 0.72, height: size * 0.72, borderRadius: size * 0.1 }} />
        : <T color={c.white} style={{ fontSize: size * 0.5, lineHeight: size * 0.75, fontWeight: "700" }}>{[...localName(school)][0]}</T>}
    </View>
  );
}

/** Large and faint, behind the card of a student. */
export function SchoolMark({ school, style }: { school: School; style: { width: number; height: number } }) {
  if (!shared) return <Image source={mark} style={style} accessible={false} />;
  return school.logo ? <Logo logo={school.logo} style={style} /> : null;
}

const s = StyleSheet.create({ icon: { alignItems: "center", justifyContent: "center", borderCurve: "continuous", overflow: "hidden" } });
