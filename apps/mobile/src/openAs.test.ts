import { afterEach, expect, test, vi } from "vitest";
import { openView } from "./openAs";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const makeView = (ended = vi.fn()) =>
  openView("https://school.example", "temporary", new Date(Date.now() + 60_000).toISOString(), ended);

test("a refused preview ends without refreshing or retrying as the opener", async () => {
  const send = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", send);
  const ended = vi.fn();
  const view = makeView(ended);
  await expect(view.GET("/api/v1/me")).rejects.toMatchObject({ code: "signed_out" });
  await expect(view.GET("/api/v1/me")).rejects.toMatchObject({ code: "signed_out" });
  expect(ended).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ method: "GET" }), expect.objectContaining({ credentials: "omit" }));
  expect(vi.mocked(fetch).mock.calls[0]![0]).toSatisfy((r: Request) => r.headers.get("authorization") === "Bearer temporary");
});

test("Stop discards a late answer and expiry refuses even a new request", async () => {
  vi.useFakeTimers();
  let reply!: (r: Response) => void;
  const send = vi.fn(() => new Promise<Response>((ok) => { reply = ok; }));
  vi.stubGlobal("fetch", send);
  const view = makeView();
  const result = view.GET("/api/v1/me");
  view.close();
  reply(Response.json({ name: "Asha" }));
  await expect(result).rejects.toMatchObject({ code: "signed_out" });
  const ended = vi.fn();
  const second = makeView(ended);
  vi.advanceTimersByTime(60_000);
  await expect(second.GET("/api/v1/me")).rejects.toMatchObject({ code: "signed_out" });
  expect(ended).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
});

test("two views never share a token, and an unavailable page does not switch accounts", async () => {
  const send = vi.fn(async (request: Request) => {
    if (request.url.endsWith("/calendar")) return Response.json({ code: "forbidden" }, { status: 403 });
    return Response.json({ name: request.headers.get("authorization") });
  });
  vi.stubGlobal("fetch", send);
  const ended = vi.fn();
  const first = makeView(ended);
  const second = openView("https://school.example", "second", new Date(Date.now() + 30_000).toISOString(), ended);
  expect((await first.GET("/api/v1/calendar")).response.status).toBe(403);
  expect((await first.GET("/api/v1/me")).data?.name).toBe("Bearer temporary");
  first.close();
  expect((await second.GET("/api/v1/me")).data?.name).toBe("Bearer second");
  expect(ended).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(3);
  expect(second).not.toHaveProperty("POST");
});
