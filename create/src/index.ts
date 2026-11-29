#!/usr/bin/env node
import { join } from "node:path";
import {
  SKILLS_QUESTION,
  answeredNo,
  createPrompter,
  installSkills,
  skillsLaterLines,
  skillsRef,
  skillsReportLines,
} from "./agent-setup.js";
import { USAGE, parseCliOptions, type CliOptions } from "./cli.js";
import { newestBascikVersion, runNpm } from "./npm.js";
import {
  ScaffoldTargetError,
  scaffold,
  validateProjectName,
} from "./scaffold.js";

const args = process.argv.slice(2);

let options: CliOptions;
try {
  options = parseCliOptions(args);
} catch (err) {
  console.error(`\nError: ${(err as Error).message}\n`);
  process.exit(1);
}
if (options.helpFlag) {
  console.log(USAGE);
  process.exit(0);
}
const {
  yesFlag,
  noDevFlag,
  noInstallFlag,
  noSkillsFlag,
  template,
  adapter,
  projectName: nameArg,
} = options;

// Without a terminal, such as in CI with no -y, piped answers are used and
// every question after the input ends takes its default.
const rl = createPrompter();

let projectName: string;

if (nameArg) {
  projectName = nameArg;
} else {
  const answer = await rl.ask("Project name (bascik-app): ");
  projectName = answer.trim() || "bascik-app";
}

const error = validateProjectName(projectName);
if (error) {
  rl.close();
  console.error(`\nError: ${error}\n`);
  process.exit(1);
}

// Neither the kind of site nor where it will be deployed is asked: a new project is the default template,
// which builds a static site and runs on the built-in server. `--template` picks another kind of site, and
// `--adapter cloudflare` or `--adapter netlify` adds an adapter for someone who already knows they want one;
// an adapter can be added to any project later.

console.log(`\nCreating Bascik project "${projectName}"…\n`);
let notes: string[];
try {
  ({ notes } = await scaffold(projectName, process.cwd(), {
    template,
    adapter,
  }));
} catch (err) {
  rl.close();
  // A refused target says what is in the way; anything else is a filesystem error worth naming.
  const message =
    err instanceof ScaffoldTargetError
      ? err.message
      : `could not create ${projectName}: ${(err as Error).message}`;
  console.error(`\nError: ${message}\n`);
  process.exit(1);
}
console.log(`✓ Scaffolded ${projectName}/\n`);
for (const note of notes) console.log(`  ${note}`);

/** A yes/no question that defaults to yes. Its `--no-*` flag always wins, and -y answers yes. */
const confirm = async (question: string, skip: boolean): Promise<boolean> =>
  skip ? false : yesFlag ? true : !answeredNo(await rl.ask(question));

const shouldInstallSkills = await confirm(SKILLS_QUESTION, noSkillsFlag);
const shouldInstall = await confirm(
  "Install dependencies now? (Y/n) ",
  noInstallFlag,
);
// The dev server needs the dependencies, so it is not offered when the install is skipped.
const shouldDev = await confirm(
  "Start the dev server after install? (Y/n) ",
  noDevFlag || !shouldInstall,
);

rl.close();

const projectDir = join(process.cwd(), projectName);

// The skills come from the tag of the release npm installs for the project's
// ranges. The default branch is not that: it can hold skills for a release npm
// does not have yet. When the registry cannot be asked, they come from it anyway.
const bascikVersion = await newestBascikVersion();

/** Printed when the skills were declined, as bascik init does, so the command is not lost. */
const skillsLater = shouldInstallSkills
  ? []
  : [
      `To install the Bascik agent skills later, run this in ${projectName}:`,
      ...skillsLaterLines(skillsRef(bascikVersion)),
      "",
    ];

if (shouldInstallSkills) {
  console.log("\nInstalling the Bascik agent skills…");
  const result = installSkills(projectDir, {
    version: bascikVersion,
  });
  for (const line of skillsReportLines(result)) console.log(line);
}

let installed = false;
if (shouldInstall) {
  console.log("\nInstalling dependencies…\n");
  const install = runNpm(["install"], projectDir);
  installed = install.ok;
  if (install.error)
    console.error(
      `\nCould not run npm: ${install.error}\nRun "npm install" in ${projectName} yourself.\n`,
    );
  else if (!install.ok)
    console.error(
      `\nnpm install did not finish. Run "npm install" in ${projectName} yourself.\n`,
    );
}

if (shouldDev && installed) {
  if (skillsLater.length > 0) console.log(`\n${skillsLater.join("\n")}`);
  console.log("\nStarting dev server…\n");
  const started = runNpm(["run", "dev"], projectDir);
  if (started.error)
    console.error(
      `\nCould not run npm: ${started.error}\nRun "npm run dev" in ${projectName} yourself.\n`,
    );
  console.log(`\nTo start again:  cd ${projectName} && npm run dev\n`);
} else {
  console.log("\nNext steps:\n");
  console.log(`  cd ${projectName}`);
  if (!installed) console.log("  npm install");
  console.log("  npm run dev\n");
  for (const line of skillsLater) console.log(line);
}

if (adapter === "cloudflare") {
  console.log("To develop in workerd:  npm run dev:cloudflare");
  console.log("To preview in workerd:  npm run build && npm run preview");
  console.log("To deploy:              npm run build && npm run deploy\n");
}

if (adapter === "netlify") {
  console.log("To develop in Netlify Dev:    npm run dev:netlify");
  console.log("To preview with netlify dev:  npm run build && npm run preview");
  console.log(
    "To deploy:                    npm run deploy (or connect the repo in Netlify)\n",
  );
}
