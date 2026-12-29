import { Failure, dayText, get, monthText, number, rupees, type Schema } from "@vidya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { icons } from "@/icons";
import { TopBar } from "@/TopBar";
import { Box, ErrorLine, Heading, IconButton, Loading, Picture, Press, Problem, Rise, Screen, Shine, T, black, usePull } from "@/ui";

type Row = Schema["SlipRow"];
type Slip = Schema["MyPayslip"];

/** While the part is off the old ones are still here. A school that never had it says so with this code. */
const off = <T,>(nothing: T) => (e: unknown) => {
  if (e instanceof Failure && e.code === "module_off") return nothing;
  throw e;
};
const load = () => get(api.GET("/api/v1/me/payslips")).catch(off<Row[]>([]));
const loadOne = (id: number) => get(api.GET("/api/v1/me/payslips/{id}", { params: { path: { id } } }));

const SHOWN = ["payslips", "shown"];
/** Amounts are hidden until somebody taps the eye, and then stay in sight on every page of this kind until the app is closed. It lies with the data, so that it goes with them when somebody logs out. */
function useShown() {
  const client = useQueryClient();
  const { data: shown } = useQuery({ queryKey: SHOWN, queryFn: () => false, enabled: false, initialData: false, staleTime: Infinity, gcTime: Infinity });
  return { shown, turn: () => client.setQueryData(SHOWN, !shown) };
}

/** The own payslips of somebody who works here. With `id` one of them, with every line. */
export default function Payslips() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return id ? <One key={id} id={Number(id)} /> : <All />;
}

/** Hidden, it says so to somebody who hears the page */
function Amount({ of, minus, kind = "strong", color = c.ink }: { of: number; minus?: boolean; kind?: "strong" | "number"; color?: string }) {
  const { t } = useTranslation();
  const { shown } = useShown();
  return <T kind={kind} color={color} accessibilityLabel={shown ? undefined : t("pay.hidden")} style={s.amount}>{shown ? `${minus && of > 0 ? "−" : ""}${rupees(of)}` : "₹ ••••"}</T>;
}

const usePaid = () => {
  const { t } = useTranslation();
  return (x: Pick<Row, "paid_on" | "paid_how">) => (x.paid_on ? t("pay.paidOn", { day: dayText(x.paid_on), how: t(`pay.how.${x.paid_how ?? "BANK"}`) }) : t("pay.waiting"));
};

/** What was paid out, black like a card in a phone wallet, with the eye. */
function Top({ slip: x, small }: { slip: Pick<Row, "month" | "kind" | "net" | "paid_on" | "paid_how">; small?: string }) {
  const { t } = useTranslation();
  const paid = usePaid();
  const { shown, turn } = useShown();
  return (
    <View style={[black, s.top]}>
      <Shine />
      <View style={s.line}>
        <View style={s.fill}>
          <T kind="heading" color={c.white}>{monthText(x.month)}</T>
          {(small || x.kind === "FINAL") && <T kind="small" color={c.line}>{[x.kind === "FINAL" && t("pay.final"), small].filter(Boolean).join(", ")}</T>}
        </View>
        <IconButton icon={shown ? EyeOff : Eye} label={t(shown ? "pay.hide" : "pay.show")} onPress={turn} />
      </View>
      <View>
        <T kind="small" color={c.line}>{t("pay.net")}</T>
        <T color={c.white} numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={shown ? undefined : t("pay.hidden")} style={s.big}>{shown ? rupees(x.net) : "₹ ••••••"}</T>
      </View>
      <T kind="small" color={c.white}>{paid(x)}</T>
    </View>
  );
}

// ── All of them ─────────────────────────────────────────────────────────────

function All() {
  const { t } = useTranslation();
  const paid = usePaid();
  // The school can take one back at any time
  const q = useQuery({ queryKey: ["payslips", "all"], queryFn: load, refetchOnMount: "always" });
  const open = (x: Row) => () => router.push({ pathname: "/payslips", params: { id: x.id } });
  const [newest, ...earlier] = q.data ?? [];
  return (
    <Screen row={<TopBar />} title={t("home.payslips")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {!newest ? (
            <View style={s.empty}>
              <Picture of={icons.payslips} style={s.picture} />
              <T kind="heading" style={s.center}>{t("pay.none")}</T>
              <T color={c.muted} style={s.center}>{t("pay.noneText")}</T>
            </View>
          ) : (
            <View style={s.part}>
              <Top slip={newest} />
              {/* The newest one stands in the list too: there every line opens in the same way */}
              {[newest, ...earlier].map((x, i) => (
                <Rise key={x.id} at={Math.min(i, 6)}>
                  <Press onPress={open(x)} style={s.row}>
                    <View style={s.fill}>
                      <T kind="strong">{monthText(x.month)}{x.kind === "FINAL" && `, ${t("pay.final")}`}</T>
                      <T kind="small" color={c.muted}>{paid(x)}</T>
                    </View>
                    <Amount of={x.net} />
                    <ChevronRight size={20} color={c.muted} />
                  </Press>
                </Rise>
              ))}
            </View>
          )}
        </>
      )}
    </Screen>
  );
}

// ── One of them ─────────────────────────────────────────────────────────────

function One({ id }: { id: number }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["payslips", "one", id], queryFn: () => loadOne(id) });
  const x = q.data;
  // Taken back by the school since the list was loaded. What was there before is not true any more
  const gone = q.error instanceof Failure && ["not_found", "module_off"].includes(q.error.code);
  return (
    <Screen row={<TopBar />} title={t("pay.slip")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : gone ? <Box><T kind="heading">{t("pay.gone")}</T><T>{t("pay.goneText")}</T></Box>
        : !x ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
          <>
            <ErrorLine error={q.error} />
            <Lines x={x} />
          </>
        )}
    </Screen>
  );
}

const onTop = ["pf", "pension", "insurance", "admin", "esi", "welfare"] as const satisfies readonly (keyof Slip["employer"])[];

function Lines({ x }: { x: Slip }) {
  const { t } = useTranslation();
  const { shown } = useShown();
  const { days } = x;
  const extra = onTop.filter((k) => x.employer[k] > 0);
  /** A part of the salary that was only paid for some of the days, and what it is for all of them */
  const less = (l: Slip["earned"][number]) =>
    shown && l.amount !== l.full ? t("pay.ofDays", { full: rupees(l.full), paid: number(days.paid), all: number(days.in_month) }) : undefined;
  const numbers = ([["uan", x.uan], ["esiNo", x.esi_no]] as const).filter(([, no]) => no);
  return (
    <>
      <Top slip={x} small={[x.login_id, x.job_title].filter(Boolean).join(", ")} />
      <View style={s.part}>
        <Heading>{t("pay.earned")}</Heading>
        <Box>
          {x.earned.map((l, i) => <Line key={i} name={l.name} small={less(l)}><Amount of={l.amount} /></Line>)}
          <Line name={t("pay.gross")} sum><Amount of={x.gross} /></Line>
        </Box>
      </View>
      <View style={s.part}>
        <Heading>{t("pay.cuts")}</Heading>
        <Box>
          {x.cuts.map((l, i) => <Line key={i} name={l.name || t(`pay.cut.${l.kind}`)}><Amount minus of={l.amount} /></Line>)}
          {x.cuts.length ? <Line name={t("pay.cutsTotal")} sum><Amount minus of={x.cuts_total} /></Line> : <T>{t("pay.noCuts")}</T>}
        </Box>
      </View>
      <View style={s.part}>
        <Heading>{t("pay.days")}</Heading>
        <Box>{(["in_month", "employed", "unpaid", "paid"] as const).map((k) => <Line key={k} name={t(`pay.day.${k}`)}><T kind="strong">{number(days[k])}</T></Line>)}</Box>
      </View>
      {extra.length > 0 && (
        <View style={s.part}>
          <Heading>{t("pay.onTop")}</Heading>
          <Box>
            <T kind="small" color={c.muted}>{t("pay.onTopText")}</T>
            {extra.map((k) => <Line key={k} name={t(`pay.employer.${k}`)}><Amount of={x.employer[k]} /></Line>)}
          </Box>
        </View>
      )}
      {numbers.length > 0 && <Box>{numbers.map(([k, no]) => <Line key={k} name={t(`pay.${k}`)}><T kind="strong" accessibilityLabel={shown ? undefined : t("pay.hiddenNumber")}>{shown ? no : "••••"}</T></Line>)}</Box>}
      <T kind="small" color={c.muted}>{t("pay.question")}</T>
    </>
  );
}

/** A name, which can be long in Hindi, and its amount. Read out as one. */
function Line({ name, small, sum, children }: { name: string; small?: string; sum?: boolean; children: ReactNode }) {
  return (
    <View style={[s.line, sum && s.sum]} accessible>
      <View style={s.fill}><T kind={sum ? "strong" : "body"}>{name}</T>{small && <T kind="small" color={c.muted}>{small}</T>}</View>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  part: { gap: 14 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  picture: { width: 96, height: 96 },
  top: { borderRadius: 32, borderCurve: "continuous", padding: 22, gap: 16, overflow: "hidden" },
  big: { fontSize: 36, lineHeight: 50, fontWeight: "700" },
  line: { flexDirection: "row", alignItems: "center", gap: 14 },
  sum: { borderTopWidth: 1.5, borderColor: c.ink, paddingTop: 12 },
  amount: { textAlign: "right" },
  row: { minHeight: 76, borderRadius: 28, borderCurve: "continuous", borderWidth: 1, borderColor: c.line, backgroundColor: c.white, paddingHorizontal: 20, paddingVertical: 12, flexDirection: "row", alignItems: "center", gap: 12 },
});
