/**
 * `scripts/dev.ts` lets a run lift every per-address limit the configs set,
 * as the e2e suite does, since all its readers send from 127.0.0.1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import { LIMIT_VARS, devVars } from "../scripts/dev.ts";

const root = join(import.meta.dirname, "..");

describe("dev vars", () => {
  it("names every per-address limit the deployed config sets", () => {
    const authored = parse(
      readFileSync(join(root, "wrangler.jsonc"), "utf8"),
      [],
      { allowTrailingComma: true },
    ) as { vars: Record<string, string> };
    const limits = Object.keys(authored.vars).filter((name) =>
      name.startsWith("GENUI_IP_"),
    );
    expect([...LIMIT_VARS].sort()).toEqual(limits.sort());
  });

  it("passes each limit that is set through, and leaves the rest to the config", () => {
    const vars = devVars({
      GENUI_IP_SENDS: "10000",
      GENUI_IP_UPLOADS: "10000",
      GENUI_IP_READERS: "",
    });
    expect(vars.GENUI_IP_SENDS).toBe("10000");
    expect(vars.GENUI_IP_UPLOADS).toBe("10000");
    expect(vars).not.toHaveProperty("GENUI_IP_READERS");
    expect(vars.IP_SALT).toBe("local-development-only");
  });
});
