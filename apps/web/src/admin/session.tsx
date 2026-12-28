import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { Failure, get, logins, school, type Schema } from "@/api";
import { Problem, Spinner } from "@/common/states";
import { ChangePassword } from "./ChangePassword";
import { LoginPage } from "./Login";

export type Me = Schema["Me"];
const Context = createContext<Me | null>(null);

export function useMe(): Me {
  const me = useContext(Context);
  if (!me) throw new Error("useMe outside of a login");
  return me;
}
/** Whether this person has the right. `everywhere`: for the whole school, not only for the own classes. */
export const may = (me: Me, permission: Schema["Permission"], everywhere = false) =>
  me.rights.some((r) => r.permission === permission && (!everywhere || r.reach === "SCHOOL"));

/** Whether the school has this part of the app now. */
export const uses = (me: Me, module: Schema["Module"]) => me.modules.includes(module);
/** For `catch`: a part that is `off` and left nothing behind has an empty page, not an error. When it went off just now, the error makes the panel ask again what the school has, see `main.tsx`. */
export const orNothing = <T,>(off: boolean, nothing: T) => (e: unknown): T => {
  if (off && e instanceof Failure && e.code === "module_off") return nothing;
  throw e;
};

/** Everything of the school is read again, but not who is logged in. */
export function useReload() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["admin"], predicate: (x) => x.queryKey[1] !== "me" });
}

/** Shows the login page, the first password page, or the panel. */
export function SchoolSession({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["admin", "me"],
    staleTime: Infinity,
    // Rights and parts of the app can change while the panel is open
    refetchOnWindowFocus: "always",
    retry: false,
    queryFn: async () => {
      if (!logins.admin.token && !(await logins.admin.refresh())) return null;
      return get(school.GET("/api/v1/me"));
    },
  });
  useEffect(() => {
    // Nothing of the last user stays in memory for the next one
    logins.admin.onEnd = () => {
      client.removeQueries({ queryKey: ["admin"], predicate: (x) => x.queryKey[1] !== "me" });
      client.setQueryData(["admin", "me"], null);
    };
  }, [client]);

  if (q.data === undefined) {
    return q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : <Spinner />;
  }
  if (q.data === null) return <LoginPage onLogin={() => void q.refetch()} />;
  if (q.data.must_change_password) return <ChangePassword onSaved={() => void q.refetch()} me={q.data} />;
  return <Context value={q.data}>{children}</Context>;
}

export async function logout() {
  await school.POST("/api/v1/auth/logout", { body: {} });
  await logins.admin.end();
}
