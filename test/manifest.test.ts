import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(
  readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8"),
) as { id: string; requirements?: { paseo?: string } };

describe("paseo-plugin.json", () => {
  it("installs as folder-fence", () => {
    expect(manifest.id).toBe("folder-fence");
  });

  it("keeps the Paseo range written by init", () => {
    expect(manifest.requirements?.paseo).toBe(">=0.21.1");
  });
});
