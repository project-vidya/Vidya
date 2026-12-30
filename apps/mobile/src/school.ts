import built from "@school/school.json";
import type { Schema } from "@vidya/shared";

/** What the app shows of a school. */
export type School = Pick<Schema["Brand"], "code" | "name" | "name_hi" | "primary_color" | "logo">;

/** The one app for all schools: what somebody logs in with says which school it is. In a school's own app the school is built in. */
export const shared = built.code === null;
export const app = built;
/** What the login sends along: a school's own app opens nothing of another school. */
export const onlySchool = built.code ?? undefined;
