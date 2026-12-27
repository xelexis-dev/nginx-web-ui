import { describe, expect, it } from "vitest";
import table from "./reserved-ports.cases.json";
import { findReservedPortConflict, type ListenContext, type ReservedPorts } from "./reserved-ports";
const tcp: ReservedPorts = { process: [3000, 3001, 5432], http: [80, 8080], streamTcp: [15555] };
it("only explicit UDP process reservations conflict with UDP streams", () => {
  const reserved: ReservedPorts = { ...tcp, processUdp: [5354], owners: { 5354: { kind: "dns" } } };
  expect(findReservedPortConflict(5354, "stream-udp", reserved)?.kind).toBe("process");
  expect(findReservedPortConflict(5354, "stream-udp", reserved)?.message).toContain("「실행 중에 이름 확인」");
  for (const port of [...tcp.process, ...tcp.http, ...tcp.streamTcp]) expect(findReservedPortConflict(port, "stream-udp", reserved)).toBeNull();
  for (const context of ["http", "stream-tcp"] as const) expect(findReservedPortConflict(5354, context, reserved)).toBeNull();
});
it("missing UDP reservations are empty, and TCP reservations retain their old behavior", () => {
  for (const reserved of [tcp, { ...tcp, processUdp: [] }]) {
    expect(findReservedPortConflict(5354, "stream-udp", reserved)).toBeNull();
    expect(findReservedPortConflict(3001, "stream-udp", reserved)).toBeNull();
    expect(findReservedPortConflict(3001, "stream-tcp", reserved)?.kind).toBe("process");
    expect(findReservedPortConflict(3001, "http", reserved)?.kind).toBe("process");
  }
});
// The API reads the same table (`control/reserved_ports.rs`), so both say the same sentence.
describe("the sentence names what uses the port", () => {
  const reserved = table.reserved as ReservedPorts;
  it.each(table.cases)("$port as $context", ({ port, context, kind, message }) => {
    const conflict = findReservedPortConflict(port, context as ListenContext, reserved);
    expect({ kind: conflict?.kind ?? null, message: conflict?.message ?? null }).toEqual({ kind, message });
  });
  it("a stored Stream names its own port and never one of the product's", () => {
    const without: ReservedPorts = { ...reserved, streamTcp: [], streamOwners: {} };
    expect(findReservedPortConflict(15432, "http", without)).toBeNull();
    expect(findReservedPortConflict(3000, "stream-tcp", without)?.message)
      .toBe(findReservedPortConflict(3000, "stream-tcp", reserved)?.message);
  });
});
