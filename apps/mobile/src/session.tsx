import { get } from "@vidya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, type ReactNode } from "react";
import { forgetAlerts } from "./alerts";
import { api, login, stored, type Me } from "./api";
import { endTrip, stopSending } from "./trip";
import { Loading, Problem } from "./ui";

/** `null`: nobody is logged in. */
const Session = createContext<Me | null>(null);
export const useSession = () => use(Session);
export function useMe(): Me {
  const me = useSession();
  if (!me) throw new Error("useMe outside of a login");
  return me;
}

/** Whether this person has the right, for the whole school or only for the own classes. */
export const may = (me: Me, permission: Me["rights"][number]["permission"]) => me.rights.some((r) => r.permission === permission);

/** Whether the school has this part of the app now. */
export const uses = (me: Me, module: Me["modules"][number]) => me.modules.includes(module);

/** A student logs in with a code from the school and has no password to change. */
export const hasPassword = (me: Me) => me.roles.some((r) => r !== "STUDENT");

/** For those who drive a bus and for parents. The server shows students no bus. */
export const seesBus = (me: Me) => uses(me, "BUSES") && me.roles.some((r) => r === "DRIVER" || r === "PARENT");

export function SessionProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      if (!login.token && !(await login.refresh())) {
        // The school may have ended this login while the app was closed, and `onEnd` did not hear of it
        await forgetAlerts().catch(() => undefined);
        return null;
      }
      return get(api.GET("/api/v1/me"));
    },
  });
  useEffect(() => {
    login.onEnd = () => {
      // Nothing of the last person stays in memory for the next one
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      client.setQueryData(["me"], null);
      void forgetAlerts();
      void stopSending();
    };
  }, [client]);
  if (q.data !== undefined) return <Session value={q.data}>{children}</Session>;
  return q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : <Loading />;
}

export async function logout() {
  await endTrip().catch(() => undefined);
  const refresh_token = await stored.load();
  // Without internet the phone still forgets the login
  await api.POST("/api/v1/auth/logout", { body: { refresh_token } }).catch(() => undefined);
  await login.end();
}
