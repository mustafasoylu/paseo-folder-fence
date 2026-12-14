import { describe, expect, it } from "vitest";
import {
  addRule,
  batches,
  parseAllowForm,
  parseCheckForm,
  parseFencedForm,
  parseProviderForm,
  removeRule,
  rulePaths,
  splitProviders,
} from "../client/rules";
import { fenceSettings } from "../shared/settings";

const settings = (input: object = {}) => fenceSettings.schema.parse(input);

describe("splitProviders", () => {
  it("trims, drops empties and dedupes in order", () => {
    expect(splitProviders(" claude, codex ,,claude,  ")).toEqual(["claude", "codex"]);
  });

  it("keeps spellings that differ only in case", () => {
    expect(splitProviders("Claude,claude")).toEqual(["Claude", "claude"]);
  });

  it("gives nothing for blank text", () => {
    expect(splitProviders(" , ")).toEqual([]);
  });
});

describe("parseFencedForm", () => {
  it("keeps a trailing space in the path and leaves out a blank note", () => {
    expect(parseFencedForm({ path: "/example/client ", note: "  " })).toEqual({
      ok: true,
      value: { path: "/example/client " },
    });
  });

  it.each(["~", "~/example", "C:\\example"])("accepts %s", (path) => {
    expect(parseFencedForm({ path, note: "why" })).toEqual({
      ok: true,
      value: { path, note: "why" },
    });
  });

  it.each(["", "example", "./example", "~other/example"])("rejects the path %j", (path) => {
    expect(parseFencedForm({ path, note: "" })).toEqual({
      ok: false,
      errors: { path: "A rule path must be absolute or start with ~/" },
    });
  });

  it("allows a note of 200 characters and rejects 201", () => {
    expect(parseFencedForm({ path: "/a", note: "x".repeat(200) }).ok).toBe(true);
    expect(parseFencedForm({ path: "/a", note: "x".repeat(201) })).toEqual({
      ok: false,
      errors: { note: "A note can have at most 200 characters" },
    });
  });
});

describe("parseAllowForm", () => {
  it("keeps a trailing space in the path", () => {
    expect(parseAllowForm({ path: "~/example " })).toEqual({ ok: true, value: "~/example " });
  });

  it("rejects a relative path", () => {
    expect(parseAllowForm({ path: "example" })).toEqual({
      ok: false,
      errors: { path: "A rule path must be absolute or start with ~/" },
    });
  });
});

describe("parseProviderForm", () => {
  it("splits the providers and keeps a trailing space in the path", () => {
    expect(parseProviderForm({ path: "/a ", providers: "claude, codex", note: "" })).toEqual({
      ok: true,
      value: { path: "/a ", providers: ["claude", "codex"] },
    });
  });

  it("reports every wrong field at once", () => {
    expect(parseProviderForm({ path: "a", providers: " , ", note: "x".repeat(201) })).toEqual({
      ok: false,
      errors: {
        path: "A rule path must be absolute or start with ~/",
        providers: "Enter at least one provider ID",
        note: "A note can have at most 200 characters",
      },
    });
  });
});

describe("parseCheckForm", () => {
  it("keeps a trailing space in the path and leaves out a blank provider", () => {
    expect(parseCheckForm({ path: "/a ", provider: " " })).toEqual({
      ok: true,
      value: { path: "/a " },
    });
  });

  it("keeps a provider", () => {
    expect(parseCheckForm({ path: "/a", provider: " codex " })).toEqual({
      ok: true,
      value: { path: "/a", provider: "codex" },
    });
  });

  it("rejects an empty path", () => {
    expect(parseCheckForm({ path: "  ", provider: "" })).toEqual({
      ok: false,
      errors: { path: "Enter a path" },
    });
  });
});

describe("overlong rule paths", () => {
  const tooLong = `/${"a".repeat(4096)}`;
  const error = { path: "A path can be at most 4096 characters" };

  it("reports the limit in the fenced form", () => {
    expect(parseFencedForm({ path: tooLong, note: "" })).toEqual({ ok: false, errors: error });
  });

  it("reports the limit in the allow only form", () => {
    expect(parseAllowForm({ path: tooLong })).toEqual({ ok: false, errors: error });
  });

  it("reports the limit in the provider form", () => {
    expect(parseProviderForm({ path: tooLong, providers: "claude", note: "" })).toEqual({
      ok: false,
      errors: error,
    });
  });
});

describe("adding and removing rules", () => {
  const before = settings({ fenced: [{ path: "/a" }, { path: "/b" }], allowOnly: ["/c"] });
  const snapshot = structuredClone(before);

  it("adds at the end without changing the input", () => {
    const next = addRule(before, "fenced", { path: "/d" });
    expect(next.fenced).toEqual([{ path: "/a" }, { path: "/b" }, { path: "/d" }]);
    expect(next.allowOnly).toEqual(["/c"]);
    expect(before).toEqual(snapshot);
  });

  it("adds to the other lists", () => {
    expect(addRule(before, "allowOnly", "/d").allowOnly).toEqual(["/c", "/d"]);
    const rule = { path: "/d", providers: ["claude"] };
    expect(addRule(before, "providerRules", rule).providerRules).toEqual([rule]);
  });

  it("removes one entry by position without changing the input", () => {
    expect(removeRule(before, "fenced", 0).fenced).toEqual([{ path: "/b" }]);
    expect(removeRule(before, "allowOnly", 0).allowOnly).toEqual([]);
    expect(before).toEqual(snapshot);
  });

  it("leaves the list alone for a position that doesn't exist", () => {
    expect(removeRule(before, "fenced", 5).fenced).toEqual(before.fenced);
  });
});

describe("rulePaths", () => {
  it("lists every rule path once", () => {
    const all = settings({
      fenced: [{ path: "/a" }],
      allowOnly: ["/b", "/a"],
      providerRules: [{ path: "/c", providers: ["claude"] }],
    });
    expect(rulePaths(all)).toEqual(["/a", "/b", "/c"]);
  });

  it("is empty for an empty fence", () => {
    expect(rulePaths(settings())).toEqual([]);
  });
});

describe("batches", () => {
  it("splits a list into parts of at most the given size", () => {
    expect(batches([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    expect(batches([], 2)).toEqual([]);
  });
});
