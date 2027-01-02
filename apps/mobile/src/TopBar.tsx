import { localName, number } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { router, usePathname, type Href } from "expo-router";
import type { LucideIcon } from "lucide-react-native";
import Banknote from "lucide-react-native/icons/banknote";
import Bell from "lucide-react-native/icons/bell";
import ListOrdered from "lucide-react-native/icons/list-ordered";
import Award from "lucide-react-native/icons/award";
import BookOpen from "lucide-react-native/icons/book-open";
import Bus from "lucide-react-native/icons/bus";
import Handshake from "lucide-react-native/icons/handshake";
import CalendarCheck from "lucide-react-native/icons/calendar-check";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import CalendarMinus from "lucide-react-native/icons/calendar-minus";
import CalendarOff from "lucide-react-native/icons/calendar-off";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import FileBadge from "lucide-react-native/icons/file-badge";
import HandCoins from "lucide-react-native/icons/hand-coins";
import House from "lucide-react-native/icons/house";
import Images from "lucide-react-native/icons/images";
import IndianRupee from "lucide-react-native/icons/indian-rupee";
import Key from "lucide-react-native/icons/key";
import KeyRound from "lucide-react-native/icons/key-round";
import LibraryBig from "lucide-react-native/icons/library-big";
import ListChecks from "lucide-react-native/icons/list-checks";
import MenuIcon from "lucide-react-native/icons/menu";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import Send from "lucide-react-native/icons/send";
import UserRound from "lucide-react-native/icons/user-round";
import UserRoundCheck from "lucide-react-native/icons/user-round-check";
import Users from "lucide-react-native/icons/users";
import X from "lucide-react-native/icons/x";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { loadInbox } from "./alerts";
import type { Me } from "./api";
import { c } from "./colors";
import { SchoolIcon } from "./SchoolIcon";
import { hasPassword, may, seesAttendance, seesBus, seesCertificates, seesEvents, seesFeeDesk, seesFees, seesOwnRequests, seesParentRequests, seesHomework, seesLibrary, seesPtm, seesResults, seesSyllabus, seesMyDays, seesMyLeave, seesPayslips, seesStudentLeave, seesTimetable, useMe, uses } from "./session";
import { Comes, IconButton, LanguageButton, T, black } from "./ui";

/** All pages of the side menu. A new part of the app gets its line here when it is built. Without `who` it is for everyone. */
const pages: [to: Href, LucideIcon, text: string, who?: (me: Me) => boolean][] = [
  ["/", House, "home.tab"],
  ["/notifications", Bell, "nav.notifications"],
  ["/attendance", CalendarCheck, "home.attendance", seesAttendance],
  ["/student-leave", CalendarMinus, "studentLeave.title", seesStudentLeave],
  ["/homework", BookOpen, "home.homework", seesHomework],
  ["/report-card", Award, "results.title", seesResults],
  ["/library", LibraryBig, "home.library", seesLibrary],
  ["/syllabus", ListOrdered, "syllabus.title", seesSyllabus],
  ["/ptm", Handshake, "home.meetings", seesPtm],
  ["/fees", IndianRupee, "home.fees", seesFees],
  ["/fee-desk", HandCoins, "homes.fees", seesFeeDesk],
  ["/timetable", CalendarClock, "home.timetable", seesTimetable],
  ["/calendar", CalendarDays, "home.calendar", (me) => uses(me, "CALENDAR")],
  ["/events", Images, "events.title", seesEvents],
  ["/my-days", UserRoundCheck, "home.myDays", seesMyDays],
  ["/my-leave", CalendarOff, "home.myLeave", seesMyLeave],
  ["/payslips", Banknote, "home.payslips", seesPayslips],
  ["/bus", Bus, "home.bus", seesBus],
  ["/requests", MessagesSquare, "home.writeSchool", seesOwnRequests],
  ["/requests", MessagesSquare, "desk.staffTitle", (me) => !seesOwnRequests(me) && seesParentRequests(me)],
  ["/certificates", FileBadge, "home.certificates", seesCertificates],
  ["/bus-stops", ListChecks, "busStops.driverTitle", (me) => seesBus(me) && uses(me, "BUS_STOPS") && me.roles.includes("DRIVER")],
  ["/send", Send, "notify.write", (me) => may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES")],
  ["/passwords", Key, "homes.passwords", (me) => may(me, "MANAGE_LOGINS")],
  ["/open-as", Users, "openAs.title", (me) => may(me, "OPEN_AS")],
  ["/account", UserRound, "nav.account"],
  ["/password", KeyRound, "account.password", hasPassword],
];

/** The top line of every page: back and the menu on the left, messages and the own account on the right. */
export function TopBar({ look }: { look?: "black" }) {
  const { t } = useTranslation();
  const me = useMe();
  const path = usePathname();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const { data: inbox } = useQuery({ queryKey: ["inbox"], queryFn: loadInbox, refetchInterval: 30_000 });
  const close = () => setOpen(false);
  // Back always leads to the first page, however many pages were opened from the menu
  const go = (to: Href) => {
    close();
    if (to === path) return;
    if (to === "/") router.dismissTo("/");
    else if (path === "/") router.push(to);
    else router.replace(to);
  };
  return (
    <>
      {/* An iPhone has no key for this */}
      {path !== "/" && <IconButton look={look} icon={ChevronLeft} label={t("app.back")} onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />}
      <IconButton look={look} icon={MenuIcon} label={t("app.menu")} onPress={() => setOpen(true)} />
      <View style={s.fill} />
      {/* On home only: one tap to Hindi and back */}
      {path === "/" && <LanguageButton />}
      <IconButton look={look} icon={Bell} label={t("nav.notifications")} count={inbox?.unseen} onPress={() => go("/notifications")} />
      <IconButton look={look} icon={UserRound} label={t("nav.account")} onPress={() => go("/account")} />
      <Modal visible={open} transparent statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={close}>
        <View style={s.shade}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={t("app.close")} onPress={close} />
          <Comes how="right" ms={280} style={s.menu} accessibilityViewIsModal>
            <View style={[s.head, { paddingTop: insets.top + 16 }]}>
              <View style={s.line}>
                <SchoolIcon school={me.school} size={72} />
                <IconButton icon={X} label={t("app.close")} onPress={close} />
              </View>
              <T kind="heading" color={c.white} accessibilityRole="header">{localName(me.school)}</T>
            </View>
            <ScrollView contentContainerStyle={[s.list, { paddingBottom: insets.bottom + 20 }]}>
              {pages.filter(([, , , who]) => !who || who(me)).map(([to, Icon, text]) => {
                const on = to === path;
                const color = on ? c.white : c.ink;
                return (
                  <Pressable key={text} accessibilityRole="menuitem" accessibilityState={{ selected: on }} onPress={() => go(to)} style={[s.item, on && black]}>
                    <Icon size={22} color={color} />
                    <T kind="strong" color={color} style={s.fill}>{t(text)}</T>
                    {to === "/notifications" && !!inbox?.unseen && <T kind="strong" color={color}>{number(inbox.unseen)}</T>}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Comes>
        </View>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  shade: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)" },
  menu: { width: "84%", maxWidth: 340, height: "100%", overflow: "hidden", backgroundColor: c.page, borderTopRightRadius: 38, borderBottomRightRadius: 38, borderCurve: "continuous" },
  head: { gap: 14, paddingHorizontal: 20, paddingBottom: 20, backgroundColor: c.ink },
  line: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  list: { gap: 6, padding: 12, paddingTop: 16 },
  item: { borderWidth: 1, borderColor: "transparent", minHeight: 58, borderRadius: 29, borderCurve: "continuous", paddingHorizontal: 18, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 16 },
});
