import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { when } from "@/i18n";
import { DataTable, Heading, type Columns } from "./DataTable";
import { Empty, Problem, Spinner } from "./states";

type Row = {
  id: number; who?: string | null; who_login?: string | null; action: string; ip?: string | null; created_at: string;
  before_data?: unknown; after_data?: unknown;
};

const details = (data: unknown) =>
  data && typeof data === "object"
    ? Object.entries(data).map(([k, v]) => `${k.replaceAll("_", " ")}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join("; ")
    : "";

export function Audit({ area, load }: { area: string; load: (before?: number) => Promise<Row[]> }) {
  const { t, i18n } = useTranslation();
  const q = useInfiniteQuery({
    queryKey: [area, "audit"],
    queryFn: ({ pageParam }) => load(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === 50 ? last.at(-1)!.id : undefined),
  });
  const rows = q.data?.pages.flat() ?? [];
  const columns: Columns<Row> = [
    { id: "when", header: t("audit.when"), cell: ({ row }) => <span className="tabular-nums">{when(row.original.created_at)}</span> },
    ...(area === "admin"
      ? [{ id: "who", header: t("audit.who"), cell: ({ row }: { row: { original: Row } }) => row.original.who ? `${row.original.who} (${row.original.who_login})` : t("audit.system") }]
      : []),
    {
      id: "what",
      header: t("audit.what"),
      cell: ({ row }) => {
        const key = `audit.action.${row.original.action}`;
        return <b>{i18n.exists(key) ? t(key) : row.original.action}</b>;
      },
    },
    {
      id: "details",
      header: t("audit.details"),
      cell: ({ row: { original: r } }) => (
        <span className="whitespace-normal">
          {r.before_data ? `${details(r.before_data)} → ` : ""}{details(r.after_data)}
        </span>
      ),
    },
    { id: "ip", header: t("audit.ip"), cell: ({ row }) => <span className="tabular-nums">{row.original.ip}</span> },
  ];
  return (
    <>
      <Heading title={t("nav.audit")} />
      {q.isPending ? <Spinner /> : q.isError && !rows.length ? <Problem error={q.error} retry={() => void q.refetch()} /> : rows.length ? (
        <DataTable columns={columns} rows={rows} id={(r) => r.id} />
      ) : (
        <div className="rounded-xl border"><Empty title={t("audit.none")} /></div>
      )}
      {q.hasNextPage && (
        <Button variant="outline" size="lg" className="mx-auto" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? t("app.loading") : t("app.older")}
        </Button>
      )}
    </>
  );
}
