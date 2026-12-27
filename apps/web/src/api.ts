import { Login, type paths } from "@vidya/shared";
import createClient from "openapi-fetch";

export { Failure, get, type Schema } from "@vidya/shared";

export type Area = "admin" | "super";

export const logins: Record<Area, Login> = {
  admin: new Login("/api/v1/auth"),
  super: new Login("/api/v1/super/auth"),
};

export const school = createClient<paths>({ fetch: logins.admin.fetch });
export const owner = createClient<paths>({ fetch: logins.super.fetch });

export function saveFile(data: Blob, name: string) {
  const url = URL.createObjectURL(data);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
