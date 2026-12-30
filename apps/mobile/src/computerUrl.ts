/** From "192.168.1.5", also with http:// or a port, to the address of the server there. `null`: this is no address. */
export function computerUrl(typed: string): string | null {
  const at = /^(?:https?:\/\/)?([a-z0-9.-]+)(?::(\d{2,5}))?\/?$/i.exec(typed.trim());
  return at && `http://${at[1]}:${at[2] ?? "8900"}`;
}
