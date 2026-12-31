import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Schema } from "@/api";
import { CodeSigns } from "@/common/CodeSigns";
import { localName } from "@/i18n";
import { useMe } from "./session";

// The slip a student gets on paper: the school with its logo, who it is for, the code, and how to log in.
// Whoever has the code can log in as that child, so a slip is only ever made from codes on the screen,
// never kept: it lives as long as what shows them.

type Row = Schema["StudentCode"];
type Student = Schema["MyStudent"];

const classOf = (s: Student) => (s.class_name ? `${s.class_name}-${s.section_name}` : "");

/** Never on the screen. `data-print` in index.css hides everything else when printing. */
export function Paper({ children }: { children: ReactNode }) {
  const logo = useMe().school.logo;
  return (
    <div data-print="page" className="hidden bg-white text-black print:block">
      {/* Loaded before somebody prints the slips, which only then are drawn */}
      {logo && <img src={logo} alt="" className="hidden" />}
      {children}
    </div>
  );
}

/** Two across, to cut out along the lines. Each pair is a block of its own, which no browser breaks at the page end. */
export function Slips({ rows }: { rows: Row[] }) {
  const slips = rows.flatMap((r) => (r.code ? [{ ...r.student, code: r.code }] : []));
  const pairs = Array.from({ length: Math.ceil(slips.length / 2) }, (_, i) => slips.slice(i * 2, i * 2 + 2));
  return pairs.map((pair) => (
    <div key={pair[0]!.id} className="grid break-inside-avoid grid-cols-2">
      {pair.map((s) => <Slip key={s.id} student={s} code={s.code} />)}
    </div>
  ));
}

function Slip({ student: s, code }: { student: Student; code: string }) {
  const { t } = useTranslation();
  const brand = useMe().school;
  return (
    <div className="-mt-px -ml-px flex min-w-0 flex-col border border-dashed border-black p-[4mm] text-[9pt] leading-snug break-words">
      <p className="flex items-center gap-[2mm]">
        {brand.logo && <img src={brand.logo} alt="" className="size-[10mm] shrink-0 object-contain" />}
        <span className="min-w-0">{localName(brand)}</span>
      </p>
      <p className="mt-[2mm] text-[12pt] leading-tight font-bold">{s.name}</p>
      {s.name_hi && <p className="text-[11pt] leading-tight" lang="hi">{s.name_hi}</p>}
      <p>
        {[s.class_name && `${t("people.class")} ${classOf(s)}`, s.roll_no != null && `${t("people.roll")} ${s.roll_no}`, `${t("people.studentId")} ${s.student_id}`].filter(Boolean).join(", ")}
      </p>
      <p className="my-[3mm] self-start rounded-md border-2 border-black px-[4mm] py-[2.5mm]"><CodeSigns code={code} className="text-[24pt]" /></p>
      <p className="mt-auto">{t("codes.slipDo")}</p>
      <p>{t("codes.slipKeep")}</p>
    </div>
  );
}
