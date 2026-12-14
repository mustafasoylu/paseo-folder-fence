import { describe, expect, it } from "vitest";
import { setPendingCheck, takePendingCheck } from "../client/pending-check";

describe("pending check", () => {
  it("takes a set path once", () => {
    setPendingCheck("/example/workspace");
    expect(takePendingCheck()).toBe("/example/workspace");
    expect(takePendingCheck()).toBeUndefined();
  });

  it("returns undefined when nothing is pending", () => {
    expect(takePendingCheck()).toBeUndefined();
  });

  it("replaces an earlier path", () => {
    setPendingCheck("/example/first");
    setPendingCheck("/example/second");
    expect(takePendingCheck()).toBe("/example/second");
    expect(takePendingCheck()).toBeUndefined();
  });
});
