import { expect, test, vi } from "vitest";
import { pushMode, pushSyncQueue, startPushSession } from "./pushLifecycle";

test("the first sync waits for the permission decision, then logout removes the listeners", async () => {
  let allow!: () => void;
  const decision = new Promise<void>((resolve) => { allow = resolve; });
  const sync = vi.fn(async () => undefined);
  const stop = vi.fn();
  const watch = vi.fn(() => stop);
  const logout = startPushSession(() => decision, sync, watch);
  await Promise.resolve();
  expect(sync).not.toHaveBeenCalled();
  expect(watch).not.toHaveBeenCalled();
  allow();
  await decision;
  await Promise.resolve();
  expect(sync).toHaveBeenCalledOnce();
  expect(watch).toHaveBeenCalledOnce();
  logout();
  expect(stop).toHaveBeenCalledOnce();
});

test("closing a session during the permission prompt skips registration and listeners", async () => {
  const sync = vi.fn(async () => undefined);
  const watch = vi.fn(() => undefined);
  const logout = startPushSession(async () => undefined, sync, watch);
  logout();
  await Promise.resolve();
  await Promise.resolve();
  expect(sync).not.toHaveBeenCalled();
  expect(watch).not.toHaveBeenCalled();
});

test("only an explicitly configured Android build asks for a push token", () => {
  expect(pushMode("android", undefined)).toBeNull();
  expect(pushMode("ios", "fcm")).toBeNull();
  expect(pushMode("web", "demo")).toBeNull();
  expect(pushMode("android", "demo")).toBe("demo");
  expect(pushMode("android", "fcm")).toBe("fcm");
});

test("logout invalidates work on its way and leaves the next login free to register", async () => {
  let session = 0;
  const queue = pushSyncQueue(() => session);
  const sent = vi.fn();
  let release!: () => void;
  const native = new Promise<void>((resolve) => { release = resolve; });
  const waiting = queue(async (current) => {
    await native;
    if (current()) sent("old");
  });
  await Promise.resolve();
  const stale = queue(async () => { sent("old rotation"); });
  session++;
  const newLogin = queue(async () => { sent("new"); });
  release();
  await Promise.all([waiting, stale, newLogin]);
  expect(sent.mock.calls).toEqual([["new"]]);
});

test("a failed registration does not prevent a later rotation or permission change", async () => {
  const queue = pushSyncQueue(() => 1);
  const first = queue(async () => { throw Error("offline"); });
  const write = vi.fn();
  const second = queue(async () => { write("rotated"); });
  const third = queue(async () => { write("remove"); });
  await expect(first).rejects.toThrow("offline");
  await Promise.all([second, third]);
  expect(write.mock.calls).toEqual([["rotated"], ["remove"]]);
});
