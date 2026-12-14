import { describe, expect, it } from "vitest";
import { fenceSettings } from "../shared/settings";

const parse = (value: unknown) => fenceSettings.schema.safeParse(value);

describe("fence settings", () => {
  it("is the host-scoped fence document", () => {
    expect(fenceSettings).toMatchObject({ id: "fence", scope: "host", version: 1 });
  });

  it("parses {} to an enabled, empty fence", () => {
    expect(fenceSettings.schema.parse({})).toEqual({
      enabled: true,
      fenced: [],
      allowOnly: [],
      blockHistoryOpens: false,
      providerRules: [],
    });
  });

  it("accepts a provider rule", () => {
    const rule = { path: "/a", providers: ["codex", "claude"], note: "n" };
    expect(parse({ providerRules: [rule] }).success).toBe(true);
    expect(fenceSettings.schema.parse({ providerRules: [rule] }).providerRules).toEqual([rule]);
  });

  it("rejects an empty providers list, an empty provider, a relative path or an unknown key", () => {
    expect(parse({ providerRules: [{ path: "/a", providers: [] }] }).success).toBe(false);
    expect(parse({ providerRules: [{ path: "/a", providers: [""] }] }).success).toBe(false);
    expect(parse({ providerRules: [{ path: "a", providers: ["codex"] }] }).success).toBe(false);
    expect(
      parse({ providerRules: [{ path: "/a", providers: ["codex"], typo: true }] }).success,
    ).toBe(false);
  });

  it("rejects unknown keys at the top level and in a fenced entry", () => {
    expect(parse({ fence: [] }).success).toBe(false);
    expect(parse({ fenced: [{ path: "/a", notes: "typo" }] }).success).toBe(false);
  });

  it.each(["/a", "~", "~/a", "C:\\a", "C:/a"])("accepts the rule path %s", (path) => {
    expect(parse({ fenced: [{ path }], allowOnly: [path] }).success).toBe(true);
  });

  it.each(["", "a", "./a", "../a", "~other/a", "C:a"])("rejects the rule path %j", (path) => {
    for (const value of [{ fenced: [{ path }] }, { allowOnly: [path] }]) {
      const result = parse(value);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toMatch(/absolute or start with ~\//);
    }
  });

  it("limits a note to 200 characters", () => {
    expect(parse({ fenced: [{ path: "/a", note: "n".repeat(200) }] }).success).toBe(true);
    expect(parse({ fenced: [{ path: "/a", note: "n".repeat(201) }] }).success).toBe(false);
  });

  it("caps a rule path at 4096 characters", () => {
    expect(parse({ fenced: [{ path: `/${"a".repeat(4095)}` }] }).success).toBe(true);
    expect(parse({ fenced: [{ path: `/${"a".repeat(4096)}` }] }).success).toBe(false);
  });
});
