import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_PORT } from "../playwright.config.ts";

// The catalog and the check after a change, in the real studio: an agent
// over MCP makes a page, copies the tested contact form into it, and each
// change's answer carries what a real browser finds on the page as the
// project's dev server built it after that change.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const PAGE = "src/pages/contact.html";
const FORM = "src/components/contact-form";

test.afterAll(() => {
  rmSync(join(PROJECT, PAGE), { force: true });
  rmSync(join(PROJECT, FORM), { recursive: true, force: true });
  rmSync(join(PROJECT, ".bascik/studio/review/contact"), {
    recursive: true,
    force: true,
  });
});

/** Call the tools in order in one MCP session; each call's reply. */
async function calls(
  list: [name: string, input: object][],
): Promise<{ isError: boolean; text: string; ms: number }[]> {
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, "..", "src", "cli.ts"), "mcp", PROJECT],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const replies: { isError: boolean; text: string; ms: number }[] = [];
  let written = "";
  let sent = performance.now();
  const next = () => {
    const call = list[replies.length];
    if (!call) return server.stdin.end();
    sent = performance.now();
    server.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: replies.length + 1,
        method: "tools/call",
        params: { name: call[0], arguments: call[1] },
      }) + "\n",
    );
  };
  server.stdout.on("data", (chunk: Buffer) => {
    written += chunk.toString();
    while (written.includes("\n")) {
      const line = written.slice(0, written.indexOf("\n"));
      written = written.slice(line.length + 1);
      const { result } = JSON.parse(line);
      replies.push({
        isError: result.isError,
        text: result.content[0].text,
        ms: Math.round(performance.now() - sent),
      });
      next();
    }
  });
  next();
  await new Promise((resolve) => server.once("exit", resolve));
  return replies;
}

test("an agent builds a contact page from the tested example, and every change answers with what the browser found", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const about = readFileSync(join(PROJECT, "src/pages/about.html"), "utf8");
  const replies = await calls([
    ["list_examples", { filter: "form" }],
    [
      "write_page",
      {
        page: "contact.html",
        html: about
          .replaceAll("About", "Contact")
          .replace(/<p>.*<\/p>/, "<p>Write to the shop.</p>"),
      },
    ],
    ["add_example", { name: "contact-form" }],
    [
      "edit_page",
      {
        page: "contact.html",
        find: "<p>Write to the shop.</p>",
        replace: "<p>Write to the shop.</p>\n      <contact-form />",
      },
    ],
    [
      "edit_component",
      {
        name: "contact-form",
        find: "max-width: 32rem;",
        replace: "max-width: 32rem;\n    min-width: 500px;",
      },
    ],
    [
      "edit_component",
      {
        name: "contact-form",
        find: "\n    min-width: 500px;",
        replace: "",
      },
    ],
  ]);
  expect(replies.map((each) => each.isError)).toEqual(Array(6).fill(false));
  const [listed, wrote, added, placed, broke, fixed] = replies.map(
    (each) => each.text,
  );
  expect(JSON.parse(listed!)).toMatchObject([{ name: "contact-form" }]);

  // A new page: reviewed once the dev server has built it.
  expect(wrote).toMatch(
    /^Created contact\.html, served at \/contact, in frame f\d+\. Call render_page to check that it builds\.\n\nChecked contact\.html after this change: No findings at \d+ widths for the \d+ rules checked\. No earlier review of this page to compare with\.$/,
  );
  // A new component is on no page yet: nothing to check.
  expect(added).toMatch(
    /^Added the component <contact-form> from Bascik's tested examples\.\nWrote: src\/components\/contact-form\/contact-form\.html\./,
  );
  expect(added).not.toContain("hecked");
  expect(existsSync(join(PROJECT, FORM, "contact-form.html"))).toBe(true);

  // The tested example, placed on a page, passes the studio's own review.
  expect(placed).toMatch(
    /^Changed contact\.html\.\n\nChecked contact\.html after this change: No findings at \d+ widths for the \d+ rules checked\. Against the review of \S+: 0 new, 0 already there, 0 gone\.$/,
  );

  // A change that breaks the page is told in that change's own answer,
  // at the component's file and line, as new.
  expect(broke).toContain(
    "Checked contact.html after this change: 2 findings at",
  );
  expect(broke).toMatch(/\n- \[new\] page-overflow, widths 360–\d+: /);
  expect(broke).toMatch(
    /\n- \[new\] past-viewport, widths 360–\d+: <form> .* \(src\/components\/contact-form\/contact-form\.html:\d+:\d+; /,
  );
  expect(broke).toContain("\nFix each at its source before saying it is done.");
  // And the fix is confirmed by the next answer.
  expect(fixed).toMatch(
    /Checked contact\.html after this change: No findings at \d+ widths for the \d+ rules checked\. Against the review of \S+: 0 new, 0 already there, 2 gone\.$/,
  );
  // The check takes no screenshots (review_page does).
  expect(existsSync(join(PROJECT, ".bascik/studio/review/contact"))).toBe(true);
  expect(
    existsSync(join(PROJECT, ".bascik/studio/review/contact/390.png")),
  ).toBe(false);
  console.log(
    `checked changes: ${replies
      .slice(1)
      .map((each) => `${each.ms} ms`)
      .join(", ")} (write_page, add_example, edit_page, edit_component ×2)`,
  );

  // The page the person sees has the form, with its fields.
  await page.goto(`http://localhost:${PROJECT_PORT}/contact`);
  await expect(page.getByTestId("contact-form")).toBeVisible();
  for (const part of ["name", "email", "message", "submit"]) {
    await expect(page.getByTestId(`contact-form-${part}`)).toBeVisible();
  }
});
