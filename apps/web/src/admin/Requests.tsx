import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { get, school, type Schema } from "@/api";
import { DataTable, Heading, PAGE_SIZE, Pager, type Columns } from "@/common/DataTable";
import { NewPasswords } from "@/common/NewPasswords";
import { Empty, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { when } from "@/i18n";

export function RequestsPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const query = { page, size: PAGE_SIZE };
  const q = useQuery({
    queryKey: ["admin", "requests", query],
    queryFn: () => get(school.GET("/api/v1/password-requests", { params: { query } })),
    placeholderData: keepPreviousData,
  });
  const done = () => {
    setPage(1);
    void client.invalidateQueries({ queryKey: ["admin"], predicate: (x) => x.queryKey[1] !== "me" });
  };
  const columns: Columns<Schema["RequestRow"]> = [
    { id: "name", header: t("people.name"), cell: ({ row }) => <b>{row.original.name}</b> },
    { id: "id", header: t("people.loginId"), cell: ({ row }) => <span className="tabular-nums">{row.original.login_number}</span> },
    { id: "phone", header: t("people.phone"), cell: ({ row }) => <span className="tabular-nums">{row.original.phone}</span> },
    { id: "asked", header: t("requests.asked"), cell: ({ row }) => when(row.original.created_at) },
    {
      id: "give",
      header: "",
      cell: ({ row: { original: r } }) => (
        <NewPasswords count={1} give={() => get(school.POST("/api/v1/users/reset-passwords", { body: { user_ids: [r.user_id] } }))} onDone={done}>
          {(start) => <Button onClick={start}><KeyRound aria-hidden /> {t("people.newPassword")}</Button>}
        </NewPasswords>
      ),
    },
  ];
  return (
    <>
      <Heading title={t("nav.requests")} text={t("requests.check")} />
      <Load q={q}>
        {(d) => d.rows.length ? (
          <>
            <DataTable columns={columns} rows={d.rows} id={(r) => r.id} stale={q.isPlaceholderData} />
            <Pager page={page} total={d.total} onPage={setPage} />
          </>
        ) : (
          <div className="rounded-xl border"><Empty title={t("requests.none")} text={t("requests.noneText")} /></div>
        )}
      </Load>
    </>
  );
}
