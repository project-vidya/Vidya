/** Serialize phone registration changes. Work queued under the previous login never uses the next one's auth. */
export function pushSyncQueue(session: () => number) {
  let pending = Promise.resolve();
  return (run: (current: () => boolean) => Promise<void>) => {
    const started = session();
    const current = () => started === session();
    const request = pending.then(async () => {
      if (current()) await run(current);
    });
    pending = request.catch(() => undefined);
    return request;
  };
}

export function pushMode(platform: string, value: unknown) {
  return platform === "android" && (value === "fcm" || value === "demo") ? value : null;
}
