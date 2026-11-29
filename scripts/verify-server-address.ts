#!/usr/bin/env tsx
/**
 * Server · which interface address the panel advertises.
 *
 * `pickPublicIPv4` (src/lib/server-address.ts) feeds the status page's `IP:port` links,
 * the FTP upload-folder host and the uptime monitor targets. The mistake it
 * exists to prevent is advertising an address that is real but unreachable from
 * outside: loopback, a docker bridge (`172.17.0.1`), a link-local address, or a
 * private NIC. Those are all present on an ordinary server, and a "first
 * non-internal IPv4" implementation would pick the wrong one depending on the
 * kernel's interface order.
 *
 * The lists are synthetic so the cases are exact and the script does not depend
 * on the machine it runs on. The mixed case deliberately lists every decoy
 * before the public interface, so a regression to "first address wins" fails
 * even on a host whose own order would have hidden it.
 *
 *   npx tsx scripts/verify-server-address.ts
 */
import assert from "node:assert/strict";
import { pickPublicIPv4 } from "../src/lib/server-address";

/** The three fields the picker reads from `os.networkInterfaces()`. */
function iface(address: string, family = "IPv4", internal = false) {
  return { address, family, internal };
}

let checks = 0;

function expect(name: string, entries: ReturnType<typeof iface>[], expected: string): void {
  assert.equal(pickPublicIPv4(entries), expected);
  checks += 1;
  console.log(`  PASS  ${name}`);
}

expect(
  "loopback (127.0.0.1, ::1) is never advertised",
  [iface("127.0.0.1", "IPv4", true), iface("::1", "IPv6", true)],
  ""
);
expect("a docker bridge (172.17.0.1) is not advertised", [iface("172.17.0.1")], "");
expect("a link-local address (169.254.x) is not advertised", [iface("169.254.77.2")], "");
expect(
  "private-only interfaces leave the answer empty",
  [iface("10.0.0.5"), iface("192.168.1.10")],
  ""
);
expect("a public interface is chosen", [iface("141.98.210.117")], "141.98.210.117");
expect(
  "the public NIC wins when loopback, docker, link-local and private come first",
  [
    iface("127.0.0.1", "IPv4", true),
    iface("172.17.0.1"),
    iface("169.254.77.2"),
    iface("10.0.0.5"),
    iface("141.98.210.117"),
  ],
  "141.98.210.117"
);
expect("no interfaces at all is empty", [], "");

console.log(`\nServer address checks passed (${checks})`);
