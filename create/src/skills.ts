/**
 * The agent skills for a new project: from the tag of the newest
 * `@bascik/bascik` the project's ranges admit, which is the release npm
 * installs. The default branch is not that, since it can hold skills for a
 * release npm does not have yet, so it is used only when the registry cannot
 * be asked.
 */
import { installSkills } from "./agent-setup.js";
import { newestBascikVersion } from "./npm.js";

type InstallOptions = NonNullable<Parameters<typeof installSkills>[1]>;

/**
 * Looks up the version, then installs the skills from its tag when `install`
 * is true. The version is returned either way, so the command printed for
 * later names the same tag.
 */
export async function setUpSkills(
  projectDir: string,
  install: boolean,
  options: Omit<InstallOptions, "version"> & { fetch?: typeof fetch } = {},
): Promise<{
  version: string | undefined;
  result?: ReturnType<typeof installSkills>;
}> {
  const { fetch: fetchVersion, ...installOptions } = options;
  const version = await newestBascikVersion({
    env: options.env,
    fetch: fetchVersion,
  });
  return install
    ? {
        version,
        result: installSkills(projectDir, { ...installOptions, version }),
      }
    : { version };
}
