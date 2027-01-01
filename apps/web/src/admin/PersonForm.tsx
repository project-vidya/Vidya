import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { Field, FieldError, SelectField } from "@/common/fields";
import { Passwords } from "@/common/NewPasswords";
import { FormError, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { childName, SamePeople, useNotByYou, type Person } from "./Person";
import { useReload } from "./session";

type Saved = (saved: Schema["Saved"]) => void;

export const STAFF: Schema["Role"][] = ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"];

/** The box for a new person: the form, and after saving the code of a student and the first passwords, which are shown once. `next`: said with them, what can be done then. */
export function AddDialog({ open, title, text, next, onClose, children }: {
  open: boolean; title: string; text?: string; next?: string; onClose: () => void; children: (saved: Saved) => ReactNode;
}) {
  const [made, setMade] = useState<Schema["Saved"]>();
  const close = () => { setMade(undefined); onClose(); };
  return (
    // Passwords that arrive after the box was closed still show, until its button is pressed: neither
    // a click beside the box nor Escape loses them.
    <Dialog open={open || !!made} onOpenChange={(o) => !o && !made && close()} disablePointerDismissal>
      <DialogContent data-print={made ? "" : undefined} showCloseButton={!made}>
        {made ? (
          <Passwords list={made.logins} student={made.code} note={next} onClose={close} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              {text && <DialogDescription>{text}</DialogDescription>}
            </DialogHeader>
            {children((r) => (r.logins.length || r.code ? setMade(r) : close()))}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Saving a person. The server answers with what is wrong field by field; the first one gets the focus. `onSame`: with the parents who may be here already, or with none when it does not ask. */
function useSave<B>(send: (body: B) => Promise<Schema["Saved"]>, onSaved: Saved, onSame?: (people: Person[]) => void) {
  const { t } = useTranslation();
  const reload = useReload();
  const form = useRef<HTMLFormElement>(null);
  const m = useMutation({
    mutationFn: send,
    // The answer holds a code and a password: forgotten with the form
    gcTime: 0,
    onSuccess: (r) => {
      onSame?.(r.same);
      if (r.errors.length || r.same.length) return;
      toast.success(t("app.saved"));
      void reload();
      onSaved(r);
    },
  });
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, [m.data]);
  const wrong = (field: string, parent?: number) => {
    const e = m.data?.errors.find((x) => x.field === field && (x.parent ?? undefined) === parent);
    return e && t(`error.${e.code}`);
  };
  return { m, form, wrong };
}

function Footer({ m, said, onCancel, disabled }: { m: { error: unknown; isPending: boolean; data?: Schema["Saved"] };
  /** In place of the text of the error */
  said?: string; onCancel: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {!!m.data?.errors.length && <p role="alert" className="font-semibold text-destructive">{t("people.notSaved")}</p>}
      {said ? <p role="alert" className="font-medium text-destructive">{said}</p> : <FormError error={m.error} />}
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>{t("app.cancel")}</Button>
        <Button type="submit" className="h-11" disabled={m.isPending || disabled}>{m.isPending ? t("app.loading") : t("app.save")}</Button>
      </DialogFooter>
    </>
  );
}

const text = (e: SyntheticEvent<HTMLFormElement>) => {
  e.preventDefault();
  const f = new FormData(e.currentTarget);
  return (k: string) => (f.get(k) as string | null) ?? "";
};

export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** With `onChange` the page keeps the value, else the form does. */
export function Relation({ name, value = "", onChange, required, error }: { name: string; value?: string; onChange?: (relation: string) => void; required?: boolean; error?: string }) {
  const { t } = useTranslation();
  return (
    <SelectField label={required ? `${t("people.relation")} *` : t("people.relation")} name={name} required={required} error={error} {...(onChange ? { value, onChange: (e) => onChange(e.target.value) } : { defaultValue: value })}>
      <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
      {["MOTHER", "FATHER", "GUARDIAN"].map((r) => <NativeSelectOption key={r} value={r}>{t(`relation.${r}`)}</NativeSelectOption>)}
    </SelectField>
  );
}

export function EditStudent({ id, onCancel, onSaved }: { id: number; onCancel: () => void; onSaved: Saved }) {
  // Never from memory: the form would write old values back
  const q = useQuery({ queryKey: ["admin", "student", id], gcTime: 0, queryFn: () => get(school.GET("/api/v1/students/{id}", { params: { path: { id } } })) });
  return <Load q={q}>{(s) => <StudentForm student={s} onCancel={onCancel} onSaved={onSaved} />}</Load>;
}

/** What a new student's form starts with, such as an admission enquiry. */
type Start = Partial<Record<"id" | "name" | "name_hi" | "class" | "dob" | "gender" | "parent" | "relation" | "phone", string>>;

/** Without `student`: a new one, with the parent, sent to `send` where it is not the plain list of students. */
export function StudentForm({ student, start, send, onCancel, onSaved }: {
  student?: Schema["StudentDetail"]; start?: Start; send?: (body: Schema["StudentForm"]) => Promise<Schema["Saved"]>; onCancel: () => void; onSaved: Saved;
}) {
  const { t } = useTranslation();
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const [cls, setCls] = useState(student?.class_name ?? start?.class ?? "");
  /** Who is here already with the name and phone of the parent. The form waits behind this question */
  const [same, setSame] = useState<Person[]>([]);
  const { m, form, wrong } = useSave<Schema["StudentForm"] | Schema["StudentChange"]>(
    (body) => student
      ? get(school.PUT("/api/v1/students/{id}", { params: { path: { id: student.id } }, body: body as Schema["StudentChange"] }))
      : send ? send(body as Schema["StudentForm"]) : get(school.POST("/api/v1/students", { body })),
    onSaved,
    setSame,
  );
  // Whoever was chosen has changed, so the form comes back: name or phone may have to change too
  const gone = !!m.variables && "parent_is" in m.variables && !!m.variables.parent_is && m.error instanceof Failure && m.error.code === "not_found";
  const asking = same.length > 0 && !gone;
  // Somebody who has gone and has no class this year needs none
  const needsClass = !student || student.status === "ACTIVE" || !!student.class_name;
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    const s = text(e);
    setSame([]);
    const own = {
      name: s("name"), name_hi: s("name_hi"), class: s("class"), section: s("section"), roll: s("roll"), dob: s("dob"),
      gender: s("gender"), blood: s("blood"), address: s("address"), srn: s("srn"), ppp: s("ppp"), pen: s("pen"), apaar: s("apaar"),
    };
    m.mutate(student
      ? { ...own, parents: student.parents.map(({ guardian_id: g }) => ({ guardian_id: g, name: s(`parent-${g}`), phone: s(`phone-${g}`), relation: s(`relation-${g}`) })) }
      : { ...own, id: s("id"), parent: s("parent"), relation: s("relation"), phone: s("phone") });
  };
  const answer = (parent_is: string) => { if (!m.isPending) m.mutate({ ...m.variables, parent_is }); };
  const must = (key: string) => `${t(key)} *`;
  return (
    <Load q={classes}>
      {(all) => {
        const open = all.filter((c) => c.sections.length);
        const sections = open.find((c) => c.name === cls)?.sections ?? [];
        if (!open.length && needsClass) return <p className="font-semibold">{t("people.noClass")}</p>;
        return (
          <>
            {/* Hidden and not gone: what was typed is still there when the answer is "Back" */}
            <form ref={form} onSubmit={submit} className={asking ? "hidden" : "grid gap-4"}>
              <p className="text-sm text-muted-foreground">{t("people.mustFill")}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                {!student && <Field label={must("people.studentId")} help={t("codes.idHelp")} name="id" defaultValue={start?.id} maxLength={30} autoCapitalize="characters" required error={wrong("id")} />}
                <Field label={must("people.name")} name="name" defaultValue={student?.name ?? start?.name} maxLength={100} required error={wrong("name")} />
                <Field label={t("people.nameHi")} name="name_hi" lang="hi" defaultValue={student?.name_hi ?? start?.name_hi ?? ""} maxLength={100} error={wrong("name_hi")} />
                <SelectField label={needsClass ? must("people.class") : t("people.class")} name="class" value={cls} onChange={(e) => setCls(e.target.value)} required={needsClass} error={wrong("class")}>
                  <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                  {open.map((c) => <NativeSelectOption key={c.id} value={c.name}>{c.name}</NativeSelectOption>)}
                </SelectField>
                <SelectField key={cls} label={t("people.section")} name="section" defaultValue={cls === student?.class_name ? (student?.section_name ?? "") : sections[0]?.name} disabled={!sections.length} error={wrong("section")}>
                  {sections.map((s) => <NativeSelectOption key={s.id} value={s.name}>{s.name}</NativeSelectOption>)}
                </SelectField>
                <Field label={t("people.roll")} name="roll" inputMode="numeric" defaultValue={student?.roll_no ?? ""} maxLength={5} error={wrong("roll")} />
                <Field label={t("people.dob")} name="dob" type="date" min="1930-01-01" max={today()} defaultValue={student?.dob ?? start?.dob ?? ""} error={wrong("dob")} />
                <SelectField label={t("people.gender")} name="gender" defaultValue={student?.gender ?? start?.gender ?? ""} error={wrong("gender")}>
                  <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                  {["FEMALE", "MALE", "OTHER"].map((g) => <NativeSelectOption key={g} value={g}>{t(`gender.${g}`)}</NativeSelectOption>)}
                </SelectField>
                <Field label={t("people.blood")} name="blood" defaultValue={student?.blood ?? ""} maxLength={5} error={wrong("blood")} />
              </div>
              <Field label={t("people.address")} name="address" defaultValue={student?.address ?? ""} maxLength={300} error={wrong("address")} />
              {student ? (
                student.parents.map((p) => (
                  <fieldset key={p.guardian_id} className="min-w-0 rounded-xl border p-4">
                    <legend className="px-1 font-semibold">{t("people.parent")}: {p.name}{p.first_contact && student.parents.length > 1 && `, ${t("parents.first")}`}</legend>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label={must("people.parentName")} name={`parent-${p.guardian_id}`} defaultValue={p.name} maxLength={100} required error={wrong("parent", p.guardian_id)} />
                      <Relation name={`relation-${p.guardian_id}`} value={p.relation} error={wrong("relation", p.guardian_id)} />
                      <Field label={t("people.phone")} help={t("people.phoneHelp")} name={`phone-${p.guardian_id}`} type="tel" defaultValue={p.phone ?? ""} maxLength={16} error={wrong("phone", p.guardian_id)} />
                    </div>
                  </fieldset>
                ))
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={must("people.parentName")} name="parent" defaultValue={start?.parent} maxLength={100} required error={wrong("parent")} />
                  <Relation name="relation" value={start?.relation} error={wrong("relation")} />
                  <Field label={t("people.phone")} help={t("people.phoneHelp")} name="phone" type="tel" defaultValue={start?.phone} maxLength={16} error={wrong("phone")} />
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t("people.srn")} name="srn" defaultValue={student?.srn ?? ""} maxLength={30} error={wrong("srn")} />
                <Field label={t("people.ppp")} name="ppp" defaultValue={student?.ppp ?? ""} maxLength={20} error={wrong("ppp")} />
                <Field label={t("people.pen")} name="pen" defaultValue={student?.pen ?? ""} maxLength={20} error={wrong("pen")} />
                <Field label={t("people.apaar")} name="apaar" defaultValue={student?.apaar ?? ""} maxLength={20} error={wrong("apaar")} />
              </div>
              <Footer m={m} said={gone ? t("parents.again") : undefined} onCancel={onCancel} />
            </form>
            {asking && <SameParent people={same} child={m.variables as Schema["StudentForm"]} m={m} onAnswer={answer} onBack={() => setSame([])} />}
          </>
        );
      }}
    </Load>
  );
}

/** Nothing is saved yet: the office says who the parent is, and that saves. */
function SameParent({ people, child, m, onAnswer, onBack }: {
  people: Person[]; child: Schema["StudentForm"]; m: { error: unknown; isPending: boolean }; onAnswer: (parentIs: string) => void; onBack: () => void;
}) {
  const { t } = useTranslation();
  const notByYou = useNotByYou();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const name = childName({ name: child.name ?? "", class_name: child.class, section_name: child.section });
  return (
    <div className="grid min-w-0 gap-4">
      <h3 ref={heading} tabIndex={-1} className="text-lg font-bold outline-none">{t("parents.same")}</h3>
      <p className="break-words">{t("parents.sameText", { child: name })}</p>
      <SamePeople people={people} refuse={notByYou} busy={m.isPending} onChoose={(p) => onAnswer(`known:${p.user_id}`)} onOther={() => onAnswer("apart")} />
      <FormError error={m.error} />
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" disabled={m.isPending} onClick={onBack}>{m.isPending ? t("app.loading") : t("app.back")}</Button>
      </DialogFooter>
    </div>
  );
}

export function EditStaff({ userId, onCancel, onSaved }: { userId: number; onCancel: () => void; onSaved: Saved }) {
  const q = useQuery({ queryKey: ["admin", "staff-member", userId], gcTime: 0, queryFn: () => get(school.GET("/api/v1/staff/{user_id}", { params: { path: { user_id: userId } } })) });
  return <Load q={q}>{(s) => <StaffForm staff={s} onCancel={onCancel} onSaved={onSaved} />}</Load>;
}

/** Without `staff`: a new one. Roles of existing staff have their own box. */
export function StaffForm({ staff, onCancel, onSaved }: { staff?: Schema["StaffDetail"]; onCancel: () => void; onSaved: Saved }) {
  const { t } = useTranslation();
  const id = useId();
  const [roles, setRoles] = useState<Schema["Role"][]>(staff?.roles ?? []);
  const { m, form, wrong } = useSave(
    (body: Schema["StaffForm"]) => get(staff
      ? school.PUT("/api/v1/staff/{user_id}", { params: { path: { user_id: staff.user_id } }, body })
      : school.POST("/api/v1/staff", { body })),
    onSaved,
  );
  const teaches = roles.includes("TEACHER");
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    const s = text(e);
    const own = { name: s("name"), job: s("job"), phone: s("phone"), email: s("email"), qualification: s("qualification"), joined: s("joined") };
    m.mutate(staff ? own : { ...own, id: s("id"), role: roles.join(",") });
  };
  const must = (key: string) => `${t(key)} *`;
  return (
    <form ref={form} onSubmit={submit} className="grid gap-4">
      <p className="text-sm text-muted-foreground">{t("people.mustFill")}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {!staff && <Field label={must("people.staffId")} help={t("people.idHelp")} name="id" maxLength={30} autoCapitalize="characters" required error={wrong("id")} />}
        <Field label={must("people.name")} name="name" defaultValue={staff?.name} maxLength={100} required error={wrong("name")} />
      </div>
      {!staff && (
        <fieldset className="grid gap-1 rounded-xl border p-4" aria-describedby={wrong("role") ? `${id}-role` : undefined}>
          <legend className="px-1 font-semibold">{must("people.role")}</legend>
          {STAFF.map((r) => (
            <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3">
              <Checkbox checked={roles.includes(r)} onCheckedChange={(on) => setRoles(on ? [...roles, r] : roles.filter((x) => x !== r))} />
              {t(`role.${r}`)}
            </label>
          ))}
          {wrong("role") && <FieldError id={`${id}-role`}>{wrong("role")!}</FieldError>}
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("people.phone")} help={t("people.phoneHelp")} name="phone" type="tel" defaultValue={staff?.phone ?? ""} maxLength={16} error={wrong("phone")} />
        <Field label={t("people.email")} name="email" type="email" defaultValue={staff?.email ?? ""} maxLength={190} error={wrong("email")} />
        <Field label={t("people.job")} name="job" defaultValue={staff?.job_title ?? ""} maxLength={60} error={wrong("job")} />
        <Field label={t("people.joined")} name="joined" type="date" min="1930-01-01" max={today()} defaultValue={staff?.joined_on ?? ""} error={wrong("joined")} />
        {teaches && <Field label={t("people.qualification")} name="qualification" defaultValue={staff?.qualification ?? ""} maxLength={150} error={wrong("qualification")} />}
      </div>
      <Footer m={m} onCancel={onCancel} disabled={!roles.length} />
    </form>
  );
}
