import i18n from "i18next";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Schema } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useMe } from "./session";

// A parent, or somebody who works here and can be one. A mistake here shows a family another family's
// child, so wherever one is chosen, name, login ID, phone and children stand together.

export type Person = Schema["Person"];
type Child = Pick<Schema["MyStudent"], "name" | "class_name" | "section_name"> & { at_school?: boolean };

/** Asha Kumar 5-A, or Asha Kumar (has left) */
export const childName = (s: Child) => {
  const name = s.class_name ? `${s.name} ${s.class_name}-${s.section_name}` : s.name;
  return s.at_school === false ? i18n.t("parents.hasLeft", { child: name }) : name;
};
export const childNames = (all: Child[]) => all.map(childName).join(", ");
/** 98765 43210, as people read it out */
export const phoneText = (phone: string) => phone.replace(/^(\d{5})(\d{5})$/, "$1 $2");

/** With these children, as the server does it when links change: the login is open with a child at the school or for somebody who works here, unless the office has blocked it. */
export const opensWith = (p: Pick<Person, "works_here" | "blocked_by_hand"> | undefined, children: Person["children"]) =>
  !p?.blocked_by_hand && (!!p?.works_here || children.some((c) => c.at_school));

/** What the last look was at. When one of these logins has other children by then, the server saves nothing. */
export const seen = (...people: (Person | undefined)[]): Schema["SeenChildren"][] =>
  people.flatMap((p) => (p ? { user_id: p.user_id, student_ids: p.children.map((c) => c.id) } : []));

/** A whole person inside a sentence: "Sunita Devi (482915, 98765 43210, sees Rohan 3-B)" */
export function useInFull() {
  const { t } = useTranslation();
  return (p: { name: string; login_number?: string | null; phone?: string | null; is_active?: boolean; works_here?: boolean; children?: Child[] }) => {
    const blocked = p.is_active === false;
    const more = [
      p.login_number, p.phone ? phoneText(p.phone) : !p.login_number && t("parents.noPhone"), p.works_here && t("parents.worksHere"), blocked && t("people.blocked"),
      p.children?.length && t(blocked ? "parents.ofShort" : "parents.seesShort", { children: childNames(p.children) }),
    ];
    return `${p.name} (${more.filter(Boolean).join(", ")})`;
  };
}

/** Why the one who is logged in cannot link this person, or nothing. */
export function useNotByYou() {
  const { t } = useTranslation();
  const me = useMe();
  return (p: Person) => (p.not_by_you ? t(p.user_id === me.id ? "error.not_yourself" : "error.more_rights_than_you") : undefined);
}

/** True a moment after it has appeared. The second click of a double click on "Next" must not press what comes in its place. */
export function useSettled() {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 700);
    return () => clearTimeout(timer);
  }, []);
  return settled;
}

/** Only spans, because it also stands in buttons and labels. Without a number: one that is still to be made. */
export function PersonInfo({ person: p, note }: { person: Omit<Person, "user_id" | "login_id" | "login_number" | "not_by_you"> & { login_number?: string | null }; note?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <span className="grid min-w-0 flex-1 justify-items-start gap-1 text-left font-normal break-words">
      <b className="text-base">{p.name}</b>
      <span className="tabular-nums">
        {p.login_number ? <>{t("people.loginId")}: <b>{p.login_number}</b></> : <b>{t("parents.newLogin")}</b>}, {p.phone ? phoneText(p.phone) : t("parents.noPhone")}
      </span>
      <span>{p.children.length ? t(p.is_active ? "parents.sees" : "parents.of", { children: childNames(p.children) }) : t("parents.seesNone")}</span>
      {(p.works_here || !p.is_active) && (
        <span className="flex flex-wrap gap-2">
          {p.works_here && <Badge variant="outline">{t("parents.worksHere")}</Badge>}
          {!p.is_active && <Badge variant="destructive">{t("people.blocked")}</Badge>}
        </span>
      )}
      {!p.is_active && <span>{t(p.blocked_by_hand ? "parents.staysBlocked" : "parents.blockedAlone")}</span>}
      {note && <span className="font-semibold">{note}</span>}
    </span>
  );
}

/** The server has found people with this name and phone. Which one is it, or is it somebody else? */
export function SamePeople({ people, refuse, busy, onChoose, onOther }: {
  people: Person[];
  /** Why this one cannot be chosen */
  refuse: (p: Person) => string | undefined;
  busy: boolean;
  onChoose: (p: Person) => void;
  onOther: () => void;
}) {
  const { t } = useTranslation();
  const off = !useSettled() || busy;
  return (
    <ul className="grid gap-3">
      {people.map((p) => {
        const no = refuse(p);
        return (
          <li key={p.user_id} className="grid gap-3 rounded-xl border p-4">
            <PersonInfo person={p} note={no} />
            {!no && <Button className="h-auto min-h-11 justify-self-start py-2 text-left whitespace-normal" disabled={off} onClick={() => onChoose(p)}>{t("parents.yesThis", { name: p.name, id: p.login_id })}</Button>}
          </li>
        );
      })}
      <li><Button variant="outline" className="h-auto min-h-11 w-full py-2 whitespace-normal" disabled={off} onClick={onOther}>{t("parents.noOther")}</Button></li>
    </ul>
  );
}
