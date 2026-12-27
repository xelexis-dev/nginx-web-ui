import { describe, expect, it } from "vitest";
import { CERT_EVENTS, DEFAULT_EVENT_TYPES, SYSTEM_EVENTS, eventLabel } from "./events";
import { renderRequest } from "./format";
import { sampleEvent } from "./payload";

describe("notification types", () => {
  it("keeps legacy event order and selects all thirteen events on new destinations", () => {
    expect(CERT_EVENTS.map(({ type }) => type)).toEqual([
      "cert.renewal_due", "cert.issued", "cert.renewed", "cert.failed",
      "cert.renew_failed", "cert.dns_awaiting", "cert.replacement_due",
    ]);
    expect(SYSTEM_EVENTS.map(({ type }) => type)).toEqual([
      "system.db_upgrade_backup_kept",
      "system.db_upgrade_activation_failed",
      "system.backup_failed",
      "config.apply-skipped", "config.apply-notice", "system.disk_low",
    ]);
    expect(DEFAULT_EVENT_TYPES).toEqual([...CERT_EVENTS, ...SYSTEM_EVENTS].map(({ type }) => type));
    expect(eventLabel("cert.replacement_due")).toBe("인증서 · 직접 올린 인증서 교체 필요");
    expect(eventLabel("config.apply-skipped")).toBe("시스템 · 설정 적용 제외");
    expect(eventLabel("config.apply-notice")).toBe("시스템 · 설정 적용 경고");
    expect(eventLabel("system.disk_low")).toBe("시스템 · 디스크 공간 부족");
    expect(eventLabel("unknown.type")).toBe("unknown.type");
  });
});

/** `apps/api/src/notify/mod.rs` checks the same for what is really sent. */
describe("a certificate that has ended", () => {
  const sent = (daysLeft: number, format: "generic" | "discord" | "dooray") => {
    const event = sampleEvent(new Date(0));
    const rendered = renderRequest(format, null, { ...event, data: { ...event.data, daysLeft } });
    if (!rendered.ok) throw new Error(rendered.error);
    return JSON.parse(rendered.request.body);
  };

  it.each([1, 0, -3])("with %i days left only days ahead are counted", (days) => {
    const [embed] = sent(days, "discord").embeds;
    expect(embed.color).toBe(days > 0 ? 0xf59e0b : 0xef4444);
    expect(embed.fields.map(({ name }: { name: string }) => name)).toEqual(
      days > 0 ? ["도메인", "남은 기간", "만료"] : ["도메인", "만료"],
    );
    const [attachment] = sent(days, "dooray").attachments;
    expect(attachment.color).toBe(days > 0 ? "orange" : "red");
    expect(attachment.text.includes("남은 기간")).toBe(days > 0);
    expect(attachment.text).toContain("\n만료: ");
    const raw = sent(days, "generic");
    expect([raw.data.daysLeft, raw.severity]).toEqual([days, "warning"]);
  });

  it.each([[-1, 0xf59e0b, "orange"], [0, 0xef4444, "red"]] as const)("without a count the date decides, %i ms from the end", (offset, discord, dooray) => {
    const end = Date.parse("2027-01-15T08:00:00.000Z");
    const sample = sampleEvent(new Date(end + offset));
    const data = { ...sample.data, daysLeft: undefined, expiresAt: new Date(end).toISOString() };
    const body = (format: "generic" | "discord" | "dooray") => {
      const rendered = renderRequest(format, null, { ...sample, event: "cert.renew_failed", data });
      if (!rendered.ok) throw new Error(rendered.error);
      return JSON.parse(rendered.request.body);
    };
    expect(body("discord").embeds[0].color).toBe(discord);
    expect(body("dooray").attachments[0].color).toBe(dooray);
    expect(body("generic").severity).toBe("warning");
  });
});
