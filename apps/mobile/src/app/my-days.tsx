import { dayText, get } from "@vidya/shared";
import { useTranslation } from "react-i18next";
import { api } from "@/api";
import { Months } from "@/Month";
import { T } from "@/ui";

const load = (month?: string) => get(api.GET("/api/v1/me/staff-attendance", { params: { query: { month } } }));

/** Everybody who works here sees the own days, as the school office has marked them. Classes are on the page `attendance`. */
export default function MyDays() {
  const { t } = useTranslation();
  return (
    <Months
      title="home.myDays" note="attendance.ownNote" of="me" load={load}
      // Without a joining date nobody knows where it begins. The server has no day before 2000
      first={(d) => d.joined_on?.slice(0, 7) ?? "2000-01"}
      more={(d) => d.joined_on && <T>{`${t("people.joined")}: ${dayText(d.joined_on)}`}</T>}
    />
  );
}
