import { ArrowDown, CircleCheck } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { Schema } from "@/api";
import { PAGE_SIZE, Pager } from "@/common/DataTable";
import { Choice } from "@/common/fields";
import { Note } from "@/common/modules";
import { Button } from "@/components/ui/button";
import { number } from "@/i18n";
import { PersonInfo, phoneText, useNotByYou } from "./Person";

type Match = Schema["Match"];
/** By the key of the match: `apart`, `together`, or `known:` and a user ID */
export type Answers = Record<string, string>;

/** How many new logins an answer makes */
export const newLogins = (m: Match, answer: string | undefined) => (answer === "apart" ? m.students.length : answer === "together" ? 1 : 0);

/**
 * Same name and phone in an Excel file: the office says for each whether it is one person. No answer is
 * chosen beforehand and there is none for all, because a careless yes shows a family another family's child.
 * The order never changes while somebody answers, and only one page is drawn, also with some thousand.
 */
export function Matches({ matches, answers, reopened, onAnswer, children }: {
  matches: Match[]; answers: Answers;
  /** Not seen before the last try to save */
  reopened: Set<string>;
  onAnswer: (key: string, answer: string) => void;
  /** The button to save, when everything is answered */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const list = useRef<HTMLUListElement>(null);
  /** Where the last answer was given: the next one is looked for from there */
  const last = useRef(-1);
  const open = matches.filter((m) => !answers[m.key]).length;
  const at = Math.min(page, Math.ceil(matches.length / PAGE_SIZE));
  const from = (at - 1) * PAGE_SIZE;
  // Nobody is both parents of one child: who is chosen for which row, and where
  const taken = useMemo(() => {
    const by = new Map<string, string>();
    for (const m of matches) for (const s of m.students) if (answers[m.key]?.startsWith("known:")) by.set(`${s.row} ${answers[m.key]}`, m.key);
    return by;
  }, [matches, answers]);
  const twice = (m: Match, answer: string) => m.students.some((s) => (taken.get(`${s.row} ${answer}`) ?? m.key) !== m.key);

  const show = (i: number) => {
    flushSync(() => setPage(Math.floor(i / PAGE_SIZE) + 1));
    const card = list.current?.children[i % PAGE_SIZE]?.querySelector<HTMLElement>("fieldset");
    card?.scrollIntoView({ block: "start" });
    card?.focus({ preventScroll: true });
  };
  const next = () => {
    const free = (m: Match) => !answers[m.key];
    const after = matches.findIndex((m, i) => i > last.current && free(m));
    const i = after < 0 ? matches.findIndex(free) : after;
    if (i < 0) return;
    // Pressing again without an answer goes on to the one after
    last.current = i;
    show(i);
  };

  return (
    // Not a grid: in one, the black line would not leave its own row
    <section className="flex min-w-0 flex-col gap-4">
      <div className="grid gap-1">
        <h2 className="text-xl font-bold">{t("import.same")}</h2>
        <p className="max-w-prose">{t("import.sameText")}</p>
        <p className="max-w-prose text-muted-foreground">{t("import.sameSome")}</p>
      </div>
      {/* On a phone under the black line of the page */}
      <div className="sticky top-16 z-10 flex flex-wrap items-center gap-3 rounded-xl bg-black p-3 pl-5 text-white md:top-3">
        <b role="status" className="flex-1 tabular-nums">{t(open ? "import.open" : "import.allAnswered", { n: number(open), all: number(matches.length) })}</b>
        {open > 0 ? <Button className="h-11" onClick={next}><ArrowDown aria-hidden /> {t("import.nextOpen")}</Button> : children}
      </div>
      <ul ref={list} className="grid gap-3">
        {matches.slice(from, from + PAGE_SIZE).map((m, i) => (
          <MatchCard key={m.key} match={m} answer={answers[m.key]} reopened={reopened.has(m.key)} twice={(answer) => twice(m, answer)} onAnswer={(answer) => { last.current = from + i; onAnswer(m.key, answer); }} />
        ))}
      </ul>
      <Pager page={at} total={matches.length} onPage={(p) => { last.current = (p - 1) * PAGE_SIZE - 1; show((p - 1) * PAGE_SIZE); }} />
    </section>
  );
}

function MatchCard({ match: m, answer, reopened, twice, onAnswer }: {
  match: Match; answer?: string; reopened: boolean; twice: (answer: string) => boolean; onAnswer: (answer: string) => void;
}) {
  const { t } = useTranslation();
  const notByYou = useNotByYou();
  const many = m.students.length > 1;
  const choice = (value: string) => ({ name: m.key, value, checked: answer === value, onChange: () => onAnswer(value) });
  return (
    <li>
      <fieldset tabIndex={-1} className="grid min-w-0 scroll-mt-48 gap-3 rounded-xl border p-4 md:scroll-mt-24">
        {/* Floated, or it would sit on the border and not in the grid */}
        <legend className="float-left flex w-full items-start justify-between gap-3">
          <span className="min-w-0 text-lg font-bold break-words">{m.name}{m.phone && <span className="tabular-nums">, {phoneText(m.phone)}</span>}</span>
          {answer && <CircleCheck className="size-6 shrink-0 text-success" aria-hidden />}
        </legend>
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{t("import.inFile")}</p>
          <ul className="break-words">
            {m.students.map((s) => <li key={s.row}>{t("import.rowOf", { row: s.row, child: `${s.name} ${s.class}` })}</li>)}
          </ul>
        </div>
        {reopened && !answer && <Note>{t("import.changedOne")}</Note>}
        <div className="grid min-w-0 gap-2">
          {m.known.map((p) => {
            const value = `known:${p.user_id}`;
            const no = twice(value) ? t("import.twice") : notByYou(p);
            return (
              <Choice key={value} {...choice(value)} disabled={!!no}>
                <span className="grid gap-1"><span className="font-semibold">{t("import.known", { name: p.name, id: p.login_number })}</span><PersonInfo person={p} note={no} /></span>
              </Choice>
            );
          })}
          {many && <Choice {...choice("together")}><span className="font-semibold">{t("import.together")}</span></Choice>}
          <Choice {...choice("apart")}><span className="font-semibold">{t(many ? "import.apart" : "import.apartOne")}</span></Choice>
        </div>
      </fieldset>
    </li>
  );
}
