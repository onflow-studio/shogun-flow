import { describe, expect, it } from "vitest";
import { allowable, allowedBy, allowLabel, ANOTHER_SOURCE, closedHost, fetchHosts, hostOfChoice, namesHost, refusedHosts } from "../src/core/hosts.ts";

describe("refused network hosts", () => {
  it("reads sandbox violations and proxy refusals, deduplicating safe DNS names", () => {
    const output = `<sandbox_violations>\ndeny network-outbound DATA.example.org:443 (host is not on the allow list)\ndeny network-outbound [::1]:80 (host is not on the allow list)\ndeny network-outbound 127.0.0.1:4700 (host is not on the allow list)\n</sandbox_violations>`;
    expect(refusedHosts("curl https://data.example.org/file https://other.example.org/file", output)).toEqual(["data.example.org"]);
    expect(refusedHosts("curl https://github.com/acme/data https://data.example.org/file", `curl: (56) CONNECT tunnel failed, response 403\n${output}`)).toEqual(["data.example.org"]);
    expect(refusedHosts("pip install https://packages.example.org/pkg", "Tunnel connection failed: 403")).toEqual(["packages.example.org"]);
    expect(refusedHosts("wget https://data.example.org/file", "X-Proxy-Error: blocked-by-allowlist")).toEqual(["data.example.org"]);
    expect(refusedHosts("curl https://data.example.org/file", "CONNECT tunnel failed, response 403")).toEqual(["data.example.org"]);
    expect(refusedHosts("curl https://data.example.org/file", "HTTP/1.1 403 Forbidden")).toEqual([]);
  });

  it("only proposes exact DNS hosts outside the machine", () => {
    for (const host of ["localhost", "foo.localhost", "127.0.0.1", "0.0.0.0", "[::1]", "192.168.1.1", "data.example.org:443", "data.example.org/path", "*.example.org", "-bad.example.org"]) expect(allowable(host)).toBe(false);
    expect(allowable("data.example.org")).toBe(true);
    for (const host of ["localhost", "LOCALHOST:4700", "foo.localhost", "127.0.0.1", "127.0.0.1:4700", "0.0.0.0", "[::1]", "[::1]:80", "::1", "192.168.1.1"]) expect(closedHost(host)).toBe(true);
    for (const host of ["overwrite", "it", "package.json", "data.example.org"]) expect(closedHost(host)).toBe(false);
    expect(fetchHosts("curl https://data.example.org/file https://127.0.0.1:4700" )).toEqual(["data.example.org"]);
    expect(allowedBy("data.example.org", ["*.example.org"])).toBe(true);
    expect(allowedBy("example.org", ["*.example.org"])).toBe(false);
  });

  it("recognizes card choices and whole source names in issues", () => {
    expect(hostOfChoice(allowLabel("data.example.org"))).toBe("data.example.org");
    expect(hostOfChoice("allow data.example.org")).toBe("data.example.org");
    expect(hostOfChoice(ANOTHER_SOURCE)).toBeNull();
    expect(namesHost("Fetch https://data.example.org/elements", "data.example.org")).toBe(true);
    expect(namesHost("Use example.org's licence", "data.example.org")).toBe(true);
    expect(namesHost("Use notexample.org instead", "data.example.org")).toBe(false);
  });
});
