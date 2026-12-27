import type { components } from "./api";

export type Schema = components["schemas"];

/** An answer from the server that is not a success. `code` has a text in hi.json and en.json. */
export class Failure extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** Where a phone keeps its refresh token. A browser has none: there it is a cookie that scripts cannot read. */
export type Keep = { load: () => Promise<string | null>; save: (token: string | null) => Promise<void> };

/** One login. The access token lives only in memory, so a restart asks for a new one first. */
export class Login {
  token: string | null = null;
  onEnd: () => void = () => {};
  private refreshing: Promise<boolean> | null = null;
  private url: string;
  private keep?: Keep;
  private wait?: number;

  constructor(url: string, keep?: Keep) {
    this.url = url;
    this.keep = keep;
    this.wait = keep && 20_000;
  }

  async start(s: Schema["Session"]) {
    // Saved first: the old refresh token is already used up
    await this.keep?.save(s.refresh_token ?? null);
    this.token = s.access_token;
  }

  async end() {
    this.token = null;
    await this.keep?.save(null);
    this.onEnd();
  }

  /** False when nobody is logged in. Requests that fail together share one refresh. */
  refresh(): Promise<boolean> {
    this.refreshing ??= this.ask().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async ask(): Promise<boolean> {
    const refresh_token = await this.keep?.load();
    if (this.keep && !refresh_token) return false;
    const r = await send(`${this.url}/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json", ...this.client() },
      body: JSON.stringify({ refresh_token }),
    }, this.wait);
    if (r.ok) await this.start((await r.json()) as Schema["Session"]);
    else if (r.status === 401) {
      this.token = null;
      await this.keep?.save(null);
    } else throw new Failure(r.status >= 500 ? "server_error" : "unknown");
    return r.ok;
  }

  fetch = async (request: Request): Promise<Response> => {
    const again = request.clone();
    const r = await send(this.signed(request), undefined, this.wait);
    if (r.status !== 401 || !this.token) return r;
    if (await this.refresh()) return send(this.signed(again), undefined, this.wait);
    this.onEnd();
    return r;
  };

  private client(): Record<string, string> {
    return this.keep ? {} : { "x-client": "web" };
  }

  private signed(r: Request): Request {
    for (const [k, v] of Object.entries(this.client())) r.headers.set(k, v);
    if (this.token) r.headers.set("authorization", `Bearer ${this.token}`);
    return r;
  }
}

/** `wait`: a phone gives up after this many milliseconds, or a dead connection keeps it loading for minutes. */
async function send(url: string | Request, init?: RequestInit, wait?: number): Promise<Response> {
  const stop = new AbortController();
  const timer = wait && setTimeout(() => stop.abort(), wait);
  try {
    return await fetch(url, { ...init, signal: stop.signal });
  } catch {
    throw new Failure("offline");
  } finally {
    clearTimeout(timer);
  }
}

/** The data of a call, or a `Failure` with the server's code. */
export async function get<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await call;
  if (response.ok) return data as T;
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === "string") throw new Failure(code);
  throw new Failure(response.status >= 500 ? "server_error" : "unknown");
}

/** Ask again only when the network or server failed, not when the answer was no. */
export const retry = (n: number, e: Error) =>
  n < 2 && e instanceof Failure && ["offline", "server_error"].includes(e.code);
