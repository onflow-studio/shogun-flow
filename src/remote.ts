// Remote access to the board over a private network, without the daemon ever listening anywhere
// but 127.0.0.1: the owner runs a proxy of their own (a mesh VPN's serve command, an SSH tunnel)
// and shogun-flow says what to run and checks each request that arrives through it. Pure: what the
// API guard asks of a request from a host that is not local, and the instructions the CLI and the
// Machine page print.

/** The header a proxy sets with who is on the other side; the default is the usual forwarded-user one. */
export const REMOTE_HEADER = "x-forwarded-user";

/** What the owner keeps about remote access: on `~/.shogun/config.json` (`remote` in `HomeConfig`). */
export interface RemoteConfig {
  on: boolean;
  /** The host names (with their port when not the default) the proxy answers on, as the browser sends them in `Host`. */
  hosts: string[];
  /** The header the proxy sets with the caller's identity. */
  header: string;
  /** The identities that may use the board through the proxy; empty, nobody. */
  allow: string[];
}

/** The last use through the proxy, kept as the setting `machine:remote.last` (the identity, never more). */
export interface RemoteLast {
  identity: string;
  at: number;
}

export const REMOTE_LAST = "machine:remote.last";

/** The two ways the owner may serve the board privately; each is their command, not shogun-flow's. */
export type RemoteKind = "mesh" | "ssh";

export interface RemoteInstructions {
  kind: RemoteKind;
  title: string;
  /** What the owner runs, as it would be typed; `<machine>` and `<host>` are theirs to fill. */
  command: string;
  /** What to set on the board afterwards, one line each. */
  lines: string[];
}

/** The instructions for one kind: the mesh VPN's serve (identity in a header, the host on the list), or an SSH tunnel (local on the other end, no header). */
export function remoteInstructions(port: number, kind: RemoteKind): RemoteInstructions {
  if (kind === "ssh") {
    return {
      kind,
      title: "an SSH tunnel",
      command: `ssh -N -L ${port}:127.0.0.1:${port} <machine>`,
      lines: [
        `then open http://127.0.0.1:${port} on the device the tunnel runs from: it arrives as local and needs nothing else`,
        "let its browser in once: open there the link shogun-flow open --print gives on this machine, or the one link another browser makes on the Machine page",
        "the tunnel is the only door: close it and the board is local again",
      ],
    };
  }
  return {
    kind,
    title: "your mesh VPN's serve command",
    command: `<mesh> serve --bg --https=443 http://127.0.0.1:${port}`,
    lines: [
      "the mesh VPN serves the board on this machine's private name, to the devices on your network, with TLS of its own",
      "add that name (as the browser sends it in Host, the port when not 443) to the hosts list, and the identities the proxy puts in its identity header to the allow list",
      "turn remote access on; without the host and an identity on the list, the guard refuses every request from the proxy",
      "link each device once: link another browser on the Machine page of a browser already let in, and open the link on the device",
    ],
  };
}

/** What the guard answers a request that is not the board's own. */
export const NOT_ALLOWED = "not allowed: the board's API answers the board only";

/** What a browser that was never let in shows in place of the board. */
export const NOT_LET_IN = "this browser is not let in: run shogun-flow open in a terminal, or link it from the Machine page of a browser that is";

/** The address that swaps a one-time key for the board's cookie (`GET /?key=<key>`). */
export function boardLink(base: string, key: string): string {
  return `${base.replace(/\/+$/, "")}/?key=${key}`;
}

/** Where a key lets a browser in: this machine, then each host on the proxy's list while remote access is on (https, as a mesh VPN serves it). */
export function boardLinks(port: number, key: string, remote: RemoteConfig): Array<{ where: string; url: string }> {
  const hosts = remote.on ? [...new Set(remote.hosts.map(normalHost).filter(Boolean))] : [];
  return [{ where: "this machine", url: boardLink(`http://127.0.0.1:${port}`, key) }, ...hosts.map((h) => ({ where: h, url: boardLink(`https://${h}`, key) }))];
}

export const REMOTE_KINDS: RemoteKind[] = ["mesh", "ssh"];

/** A local Host: the daemon's own; what every request had to be before remote access. */
export const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;

/** A host name as the proxy's list keeps it: lower case, no trailing dot, `:443` and `:80` dropped. */
export function normalHost(host: string): string {
  const h = host.trim().toLowerCase().replace(/\.$/, "").replace(/\.(:\d+)$/, "$1");
  return h.replace(/:(443|80)$/, "");
}

export type RemoteVerdict = { ok: true; local: true } | { ok: true; local: false; identity: string } | { ok: false; reason: string };

/**
 * What the guard asks of a request by its `Host` and the proxy's identity header: a local Host is as
 * it always was; any other needs remote access on, the host on the list, and an identity on the
 * allow list in the header the proxy sets. The reason, when refused, is for the log alone: the
 * answer is the same 403 as any refused request.
 */
export function remoteAllowed(host: string, header: (name: string) => string | undefined, remote: RemoteConfig): RemoteVerdict {
  if (LOCAL_HOST.test(host)) return { ok: true, local: true };
  if (!remote.on) return { ok: false, reason: "remote access is off" };
  const named = normalHost(host);
  if (!remote.hosts.some((h) => normalHost(h) === named)) return { ok: false, reason: `the host is not on the list` };
  const identity = (header(remote.header) ?? "").trim();
  if (!identity) return { ok: false, reason: `no ${remote.header} header from the proxy` };
  if (!remote.allow.includes(identity)) return { ok: false, reason: "the identity is not on the allow list" };
  return { ok: true, local: false, identity };
}

/** One line for the Machine page and `shogun-flow remote status`. */
export function remoteLine(remote: RemoteConfig, last: RemoteLast | null, now = Date.now()): string {
  if (!remote.on) return "remote access is off: the board answers this machine only";
  const who = remote.allow.length ? `${remote.allow.length} ${remote.allow.length === 1 ? "identity" : "identities"} allowed` : "nobody allowed yet";
  const where = remote.hosts.length ? `on ${remote.hosts.join(", ")}` : "no host on the list yet";
  const used = last ? `last used by ${last.identity} ${ago(now - last.at)} ago` : "not used yet";
  return `remote access is on: ${where}, ${who}, ${used}`;
}

function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}
