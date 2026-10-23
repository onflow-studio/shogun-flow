import { isIP } from "node:net";

/** This machine stays closed to sandboxed sessions, including the daemon's port. */
export const LOOPBACK = ["localhost", "*.localhost", "127.0.0.1", "0.0.0.0", "[::1]"];
export const ANOTHER_SOURCE = "use another source";

export function allowable(host: string): boolean {
  if (host.length > 253 || host !== host.trim() || isIP(host) || /[:/\[\]*]/.test(host)) return false;
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2 || labels.some((s) => !s || s.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s))) return false;
  // A last label that is a number makes the whole name an IPv4 address to a URL parser and the resolver: `127.1`, `0x7f.1`.
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(labels.at(-1)!)) return false;
  return !labels.includes("localhost") && !LOOPBACK.includes(host.toLowerCase());
}

/** A host no answer opens: this machine's names, anything under `localhost`, an IP literal, with or without a port. */
export function closedHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[([^\]]*)\](?::\d+)?$/, "$1").replace(/^([^:]*):\d+$/, "$1");
  return name === "localhost" || name.endsWith(".localhost") || isIP(name) !== 0;
}

export function fetchHosts(command: string): string[] {
  const found: string[] = [];
  for (const match of command.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    try {
      const host = new URL(match[0]).hostname.toLowerCase();
      if (allowable(host) && !found.includes(host)) found.push(host);
    } catch { /* A partial URL names no host. */ }
  }
  return found;
}

/** Prefer the sandbox's exact host list; infer from URLs only when the proxy gives no list. */
export function refusedHosts(command: string, output: string): string[] {
  const found: string[] = [];
  const hasViolations = /<sandbox_violations>/i.test(output);
  const withoutViolations = output.replace(/<sandbox_violations>[\s\S]*?<\/sandbox_violations>/gi, "");
  for (const block of output.matchAll(/<sandbox_violations>([\s\S]*?)<\/sandbox_violations>/gi)) {
    for (const line of block[1]!.split("\n")) {
      const match = /deny network-outbound\s+(\[[^\]]+\]|[^\s:(]+)(?::\d+)?(?:\s|\(|$)/i.exec(line);
      const host = match?.[1]?.toLowerCase();
      if (host && allowable(host) && !found.includes(host)) found.push(host);
    }
  }
  if (!hasViolations && /X-Proxy-Error:\s*blocked-by-allowlist|host is not on the allow list|CONNECT tunnel failed, response 403|Tunnel connection failed:\s*403/i.test(withoutViolations)) {
    for (const host of fetchHosts(`${command}\n${withoutViolations}`)) if (!found.includes(host)) found.push(host);
  }
  return found;
}

export function allowedBy(host: string, list: readonly string[]): boolean {
  const name = host.toLowerCase();
  return list.some((item) => {
    const rule = item.toLowerCase();
    return rule === name || (rule.startsWith("*.") && name.endsWith(rule.slice(1)) && name !== rule.slice(2));
  });
}

export const allowLabel = (host: string) => `allow ${host} for this project`;
export function hostOfChoice(label: string): string | null {
  return /^allow\s+([^\s]+?)(?:\s+for this project)?$/i.exec(label.trim())?.[1]?.toLowerCase() ?? null;
}
export const anotherSourceText = (host: string) => `The owner says: don't wait for ${host}. Use another reachable source, and say in the pull request which source and licence you used.`;
export const allowedNote = (host: string) => `The owner allowed ${host} for this project: the sandbox lets you reach it now. Try the request again, then carry on.`;

export function namesHost(text: string, host: string): boolean {
  const names = [host.toLowerCase(), host.slice(host.indexOf(".") + 1).toLowerCase()].filter((name) => name.includes("."));
  const lower = text.toLowerCase();
  return names.some((name) => {
    let at = lower.indexOf(name);
    while (at !== -1) {
      const before = lower[at - 1] ?? "";
      // Sentence punctuation after a name ends it: "Use data.example.org." names data.example.org.
      const after = lower.slice(at + name.length).replace(/^[.,;:)!?]+(?=[^a-z0-9-]|$)/, "")[0] ?? "";
      if (!/[a-z0-9.-]/.test(before) && !/[a-z0-9.-]/.test(after)) return true;
      at = lower.indexOf(name, at + 1);
    }
    return false;
  });
}
