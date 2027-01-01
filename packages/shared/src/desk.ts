// The family desk: parents' requests and certificates (docs/REQUESTS.md, docs/CERTIFICATES.md).

/**
 * The ID that goes with what is sent: the one of the last try while nothing was changed, so that a lost answer and a second press
 * count once on the server, and a new one as soon as anything is different.
 */
export function keepClientId<T extends Record<string, unknown>>(last: (T & { client_id: string }) | undefined, body: T, make: () => string): T & { client_id: string } {
  const keys = Object.keys(body);
  const same = !!last && keys.length === Object.keys(last).length - 1 && keys.every((k) => last[k] === body[k]);
  return { ...body, client_id: same ? last.client_id : make() };
}
