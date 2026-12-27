import { beforeEach, expect, test, vi } from "vitest";
import { Failure, Login } from "./client";

// A server that accepts only the newest tokens, like the real one
let refresh = "r1", access = "a1", refreshes = 0, saved: string | null = null, online = true;
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  [refresh, access, refreshes, saved, online] = ["r1", "a1", 0, "r1", true];
  vi.stubGlobal("fetch", async (r: Request | string, init?: RequestInit) => {
    if (!online) throw new TypeError("Network request failed");
    if (typeof r === "string") {
      if (JSON.parse(String(init!.body)).refresh_token !== refresh) return json(401, { code: "signed_out" });
      refreshes++;
      [refresh, access] = [`r${refreshes + 1}`, `a${refreshes + 1}`];
      return json(200, { access_token: access, refresh_token: refresh, must_change_password: false });
    }
    return r.headers.get("authorization") === `Bearer ${access}` ? json(200, { got: await r.text() }) : json(401, {});
  });
});
const login = () => new Login("http://x/auth", { load: async () => saved, save: async (t) => void (saved = t) });
const post = () => new Request("http://x/thing", { method: "POST", body: "hello" });

test("calls that fail together share one refresh and are sent again with their body", async () => {
  const l = login();
  l.token = "old";
  const all = await Promise.all([l.fetch(post()), l.fetch(post()), l.fetch(post())]);
  for (const r of all) expect(await r.json()).toEqual({ got: "hello" });
  expect([refreshes, saved]).toEqual([1, "r2"]);
});

test("a refused refresh ends the login and forgets the token", async () => {
  const l = login();
  l.onEnd = vi.fn();
  l.token = "old";
  refresh = "used elsewhere";
  expect((await l.fetch(post())).status).toBe(401);
  expect([saved, l.token]).toEqual([null, null]);
  expect(l.onEnd).toHaveBeenCalledOnce();
});

test("no internet keeps the login", async () => {
  const l = login();
  online = false;
  await expect(l.refresh()).rejects.toEqual(new Failure("offline"));
  expect(saved).toBe("r1");
  online = true;
  expect(await l.refresh()).toBe(true);
});

test("nobody logged in: the server is not asked", async () => {
  saved = null;
  expect(await login().refresh()).toBe(false);
  expect(refreshes).toBe(0);
});

test("a server that never answers is given up on a phone, and the login stays", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_: unknown, init: RequestInit) => new Promise((_, no) => init.signal!.addEventListener("abort", () => no(new Error("aborted")))));
  const result = expect(login().refresh()).rejects.toMatchObject({ code: "offline" });
  await vi.advanceTimersByTimeAsync(20_000);
  await result;
  expect(saved).toBe("r1");
  vi.useRealTimers();
});
