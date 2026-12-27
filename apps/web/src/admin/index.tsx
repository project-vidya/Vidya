import { useQuery } from "@tanstack/react-query";
import { Bell, Bus, FileSpreadsheet, GraduationCap, History, KeyRound, LayoutDashboard, School, UserRound, UsersRound } from "lucide-react";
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
import { SetupPage } from "./Setup";
import { SchoolSession, can, logout, useMe } from "./session";

const loadAudit = (before_id?: number) => get(school.GET("/api/v1/audit-logs", { params: { query: { before_id } } }));

function Panel() {
  const { t } = useTranslation();
  const me = useMe();
  const admin = can(me, "SCHOOL_ADMIN");
  const heads = can(me, "SCHOOL_ADMIN", "PRINCIPAL");
  const office = can(me, "SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT");
  // The dashboard knows how many people wait for a password
  const d = useQuery({ queryKey: ["admin", "dashboard"], queryFn: () => get(school.GET("/api/v1/dashboard")), enabled: admin });
  // The server checks every one of these again
  const pages = [
    { show: office, path: "", icon: LayoutDashboard, text: "dashboard", page: <DashboardPage /> },
    { show: office, path: "students", icon: GraduationCap, text: "students", page: <StudentsPage /> },
    { show: office, path: "staff", icon: UsersRound, text: "staff", page: <StaffPage /> },
    { show: office, path: "setup", icon: School, text: "setup", page: <SetupPage /> },
    { show: office, path: "buses", icon: Bus, text: "buses", page: <BusesPage /> },
    { show: admin, path: "notifications", icon: Bell, text: "notifications", page: <NotificationsPage /> },
    { show: admin, path: "import", icon: FileSpreadsheet, text: "import", page: <ImportPage /> },
    { show: admin, path: "requests", icon: KeyRound, text: "requests", page: <RequestsPage />, count: d.data?.password_requests },
    { show: heads, path: "audit", icon: History, text: "audit", page: <Audit area="admin" load={loadAudit} /> },
    { show: true, path: "account", icon: UserRound, text: "account", page: <AccountPage /> },
  ].filter((p) => p.show);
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
