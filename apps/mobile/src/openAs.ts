import { Failure, type paths } from "@vidya/shared";
import createClient from "openapi-fetch";

/** The temporary login has no refresh and never goes through the phone's Login or its storage.
 * Stop also invalidates a response already on its way, even if the phone could not cancel it. */
export function openView(server: string, access: string, expiresAt: string, ended: () => void) {
  const until = Math.min(Date.parse(expiresAt), Date.now() + 15 * 60_000);
  const pending = new Set<AbortController>();
  const close = () => {
    access = "";
    for (const request of pending) request.abort();
    pending.clear();
  };
  const check = () => {
    if (access && !(Date.now() < until)) {
      close();
      ended();
    }
    if (!access) throw new Failure("signed_out");
  };
  const client = createClient<paths>({
    baseUrl: server,
    fetch: async (request) => {
      check();
      if (request.method !== "GET") throw new Failure("forbidden");
      const abort = new AbortController();
      pending.add(abort);
      const timer = setTimeout(() => abort.abort(), 20_000);
      try {
        request.headers.set("authorization", "Bearer " + access);
        const response = await fetch(request, { credentials: "omit", signal: abort.signal }).catch(() => {
          throw new Failure("offline");
        });
        check();
        if (response.status === 401) {
          close();
          ended();
          throw new Failure("signed_out");
        }
        return response;
      } finally {
        clearTimeout(timer);
        pending.delete(abort);
      }
    },
  });
  return { GET: client.GET, close, until };
}

export type ViewOnly = Pick<ReturnType<typeof openView>, "GET">;
