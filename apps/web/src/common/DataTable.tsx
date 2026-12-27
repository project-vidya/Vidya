import { tableFeatures, useTable, type ColumnDef } from "@tanstack/react-table";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";

// Pages, search and order are the server's work, so the table itself needs no extra features
const features = tableFeatures({});
export type Columns<T extends object> = ColumnDef<typeof features, T>[];
export const PAGE_SIZE = 25;

export function DataTable<T extends object>({ columns, rows, id, stale }: {
  columns: Columns<T>;
  rows: T[];
  id: (row: T) => string | number;
  /** New rows are on their way. */
  stale?: boolean;
}) {
  const table = useTable({ features, columns, data: rows, getRowId: (r: T) => String(id(r)) });
  return (
    <div className={cn("overflow-hidden rounded-xl border transition-opacity", stale && "opacity-60")} aria-busy={stale}>
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((g) => (
            <TableRow key={g.id} className="bg-secondary hover:bg-secondary">
              {g.headers.map((h) => (
                <TableHead key={h.id} className="font-semibold">
                  {h.isPlaceholder ? null : <table.FlexRender header={h} />}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((r) => (
            <TableRow key={r.id}>
              {r.getAllCells().map((c) => (
                <TableCell key={c.id}>
                  <table.FlexRender cell={c} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const { t } = useTranslation();
  if (total <= PAGE_SIZE && page === 1) return null;
  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  return (
    <nav className="flex flex-wrap items-center justify-between gap-3" aria-label={t("app.range", { from, to, total })}>
      <p className="text-muted-foreground">
        {t("app.range", { from: number(from), to: number(to), total: number(total) })}
      </p>
      <div className="flex gap-2">
        <Button variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden /> {t("app.previous")}
        </Button>
        <Button variant="outline" disabled={to >= total} onClick={() => onPage(page + 1)}>
          {t("app.next")} <ChevronRight aria-hidden />
        </Button>
      </div>
    </nav>
  );
}

/** Asks the server once typing pauses, not on every letter. `first`: the search that is in the address when the page opens. */
export function SearchBox({ label, first = "", onSearch }: { label: string; first?: string | null; onSearch: (text: string) => void }) {
  const [text, setText] = useState(first ?? "");
  useEffect(() => {
    const timer = setTimeout(() => onSearch(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text, onSearch]);
  return (
    <div className="relative min-w-60 flex-1">
      <Search className="absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={text}
        maxLength={60}
        onChange={(e) => setText(e.target.value)}
        className="pl-10"
      />
    </div>
  );
}

export function Heading({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{title}</h1>
        {text && <p className="mt-1 text-muted-foreground">{text}</p>}
      </div>
      {children}
    </div>
  );
}
