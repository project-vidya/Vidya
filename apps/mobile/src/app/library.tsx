import { Failure, dayText, get } from "@vidya/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "@/api";
import { c } from "@/colors";
import { ChildSwitch, useChosenChild } from "@/Today";
import { TopBar } from "@/TopBar";
import { Box, Button, ErrorLine, Loading, Problem, Screen, T, usePull } from "@/ui";

const PAGE_SIZE = 25;

export default function Library() {
  const { t } = useTranslation();
  const child = useChosenChild();
  const student = child?.id ?? 0;
  const q = useInfiniteQuery({
    queryKey: ["library", student],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => get(api.GET("/api/v1/me/library", { params: { query: { student, page: pageParam, size: PAGE_SIZE } } })),
    getNextPageParam: (last, _pages, page) => page * PAGE_SIZE < last.total ? page + 1 : undefined,
    enabled: !!child,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const pull = usePull(q.refetch);
  const today = q.data?.pages[0]?.today;
  const loans = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const denied = q.error instanceof Failure && ["forbidden", "module_off", "not_found", "signed_out"].includes(q.error.code);
  return (
    <Screen row={<TopBar />} title={t("home.library")} refreshControl={child ? pull : undefined}>
      <ChildSwitch />
      {!child ? <Box><T>{t("home.noChildren")}</T></Box>
        : q.isPending ? <Loading />
          : denied || (q.isError && !q.data) ? <Problem error={q.error} retry={() => void q.refetch()} />
            : <>
              <ErrorLine error={q.error} />
              {loans.length === 0 && <Box><T color={c.muted}>{t("library.emptyLoans")}</T></Box>}
              {loans.map((loan) => (
                <Box key={loan.id}>
                  <T kind="strong">{loan.title}</T>
                  <T kind="small" color={c.muted}>{loan.author ? t("library.copyName", { title: loan.author, accession: loan.accession_no }) : loan.accession_no}</T>
                  <T>{t(loan.returned_on ? "library.status.RETURNED" : today && loan.due_on < today ? "library.status.OVERDUE" : "library.status.ON_LOAN")}</T>
                  <T kind="small" color={c.muted}>{t("library.loanIssued", { date: dayText(loan.issued_on) })}</T>
                  <T kind="small" color={c.muted}>{t("library.loanDue", { date: dayText(loan.due_on) })}</T>
                  {loan.returned_on && <T kind="small" color={c.muted}>{t("library.loanReturned", { date: dayText(loan.returned_on) })}</T>}
                </Box>
              ))}
              {q.hasNextPage && <Button kind="quiet" text={t("app.next")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
            </>}
    </Screen>
  );
}
