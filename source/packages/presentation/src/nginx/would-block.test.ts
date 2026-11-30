import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { wouldBlock } from "./would-block";

type Example = Parameters<typeof wouldBlock>[1] & {
  name: string;
  addresses: string[];
  blocked: string[];
};
const openapi = JSON.parse(readFileSync(new URL("../../../contracts/openapi.json", import.meta.url), "utf8"));
const examples: Example[] = openapi.paths["/api/v1/servers/{id}/recent-clients"].get["x-nwui-ip-access-examples"];

it.each(examples)("$name", ({ addresses, blocked, mode, entries }) => {
  expect(wouldBlock(addresses, { mode, entries })).toEqual(blocked);
});

it("suppresses a warning for invalid draft entries and skips invalid sample addresses", () => {
  const addresses = ["::1", "2001:db8::", "127.0.0.1", "invalid"];
  expect(wouldBlock(addresses, { mode: "blacklist", entries: ["::/0", "127.0.0.1/32"] }))
    .toEqual(addresses.slice(0, -1));
  for (const invalid of ["1.2.3.999", "01.2.3.4", "2001:db8::/129", "::1/64/1", "::1%test", "192.0.2.1/"]) {
    expect(wouldBlock(addresses, { mode: "whitelist", entries: [invalid] })).toEqual([]);
  }
});
