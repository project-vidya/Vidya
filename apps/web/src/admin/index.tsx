import { useQuery } from "@tanstack/react-query";
import { Bell, Bus, FileSpreadsheet, GraduationCap, History, KeyRound, LayoutDashboard, School, ShieldCheck, UserRound, UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Navigate, Route, Routes } from "react-router";
import { get, school } from "@/api";
import { Audit } from "@/common/Audit";
import { Shell, type NavItem } from "@/common/Shell";
import { localName } from "@/i18n";
import { AccountPage } from "./Account";
import { BusesPage } from "./Buses";
import { DashboardPage } from "./Dashboard";
import { ImportPage } from "./Import";
import { NotificationsPage } from "./Notifications";
import { StaffPage, StudentsPage } from "./People";
import { RequestsPage } from "./Requests";
import { RightsPage } from "./Rights";
import { SetupPage } from "./Setup";
import { SchoolSession, logout, may, useMe } from "./session";

const loadAudit = (before_id?: number) => get(school.GET("/api/v1/audit-logs", { params: { query: { before_id } } }));

function Panel() {
  const { t } = useTranslation();
  const me = useMe();
  // The dashboard knows how many people wait for a password
  const d = useQuery({ queryKey: ["admin", "dashboard"], queryFn: () => get(school.GET("/api/v1/dashboard")), enabled: may(me, "SEE_SCHOOL") && may(me, "MANAGE_LOGINS") });
  // The server checks every one of these again
  const work = [
    { show: may(me, "SEE_SCHOOL"), path: "", icon: LayoutDashboard, text: "dashboard", page: <DashboardPage /> },
    { show: may(me, "SEE_STUDENTS"), path: "students", icon: GraduationCap, text: "students", page: <StudentsPage /> },
    { show: may(me, "SEE_STAFF"), path: "staff", icon: UsersRound, text: "staff", page: <StaffPage /> },
    { show: may(me, "SEE_SCHOOL"), path: "setup", icon: School, text: "setup", page: <SetupPage /> },
    { show: may(me, "SEE_BUSES"), path: "buses", icon: Bus, text: "buses", page: <BusesPage /> },
    { show: may(me, "SEND_NOTIFICATIONS"), path: "notifications", icon: Bell, text: "notifications", page: <NotificationsPage /> },
    { show: may(me, "CHANGE_STUDENTS") || may(me, "CHANGE_STAFF"), path: "import", icon: FileSpreadsheet, text: "import", page: <ImportPage /> },
    { show: may(me, "MANAGE_LOGINS"), path: "requests", icon: KeyRound, text: "requests", page: <RequestsPage />, count: d.data?.password_requests },
    { show: may(me, "CHANGE_PERMISSIONS"), path: "rights", icon: ShieldCheck, text: "rights", page: <RightsPage /> },
    { show: may(me, "SEE_LOG"), path: "audit", icon: History, text: "audit", page: <Audit area="admin" load={loadAudit} /> },
  ].filter((p) => p.show);
  const pages = [...work, { path: "account", icon: UserRound, text: "account", page: <AccountPage onlyPage={!work.length} />, count: undefined }];
  const items: NavItem[] = pages.map((p) => ({ to: `/admin/${p.path}`.replace(/\/$/, ""), text: t(`nav.${p.text}`), icon: p.icon, count: p.count }));
  return (
    <Shell title={localName(me.school)} subtitle={me.name} items={items} onLogout={() => void logout()}>
      <Routes>
        {pages.map((p) => <Route key={p.path} path={p.path} element={p.page} />)}
        <Route path="*" element={<Navigate to={items[0]!.to} replace />} />
      </Routes>
    </Shell>
  );
}

export default function Admin() {
  return <SchoolSession><Panel /></SchoolSession>;
}
