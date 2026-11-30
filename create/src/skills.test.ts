import { describe, expect, it, vi } from "vitest";
import { SKILLS_REPO } from "./agent-setup.ts";
import { setUpSkills } from "./skills.ts";

const ok = {
  status: 0,
  stdout: "",
  stderr: "",
  pid: 1,
  output: [],
  signal: null,
};
const answer = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));
/** The skills source each npx run was given, from its arguments. */
const sources = (spawn: ReturnType<typeof vi.fn>) =>
  spawn.mock.calls.map(([, args]) =>
    (args as string[]).find((arg) => arg.startsWith(SKILLS_REPO)),
  );

describe("setUpSkills", () => {
  const common = {
    platform: "linux" as const,
    env: { PATH: "/bin" },
    exists: () => true,
  };

  it("installs the skills from the tag of the version the registry names", async () => {
    const spawn = vi.fn(() => ok);
    const fetch = answer({ version: "1.1.1" });
    const { version, result } = await setUpSkills("/work/app", true, {
      ...common,
      spawn,
      fetch,
    });
    expect(version).toBe("1.1.1");
    expect(sources(spawn)).toEqual([`${SKILLS_REPO}#v1.1.1`]);
    expect(result).toMatchObject({ status: "pinned", ref: "v1.1.1" });
  });

  it("installs from the default branch when the registry cannot be asked", async () => {
    const spawn = vi.fn(() => ok);
    const fetch = vi.fn(async () => {
      throw new Error("offline");
    });
    const { version } = await setUpSkills("/work/app", true, {
      ...common,
      spawn,
      fetch,
    });
    expect(version).toBeUndefined();
    expect(sources(spawn)).toEqual([SKILLS_REPO]);
  });

  it("only looks the version up when the skills are not installed now", async () => {
    const spawn = vi.fn(() => ok);
    const { version, result } = await setUpSkills("/work/app", false, {
      ...common,
      spawn,
      fetch: answer({ version: "1.1.1" }),
    });
    expect(version).toBe("1.1.1");
    expect(result).toBeUndefined();
    expect(spawn).not.toHaveBeenCalled();
  });
});
