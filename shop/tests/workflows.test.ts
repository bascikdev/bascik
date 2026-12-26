import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

function eventBlock(file: string, event: string) {
  const text = readFileSync(`../.github/workflows/${file}.yml`, "utf8");
  const on = text.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  const block = on?.match(
    new RegExp(`^  ${event}:\\n([\\s\\S]*?)(?=^  \\w|(?![\\s\\S]))`, "m"),
  )?.[1];
  if (!block) throw new Error(`Missing ${event} trigger in ${file}`);
  return block;
}

test.each(["ci", "codeql"])(
  "%s excludes shop-only push and pull request events",
  (workflow) => {
    for (const event of ["push", "pull_request"]) {
      const block = eventBlock(workflow, event);
      expect(block).toMatch(/paths-ignore:\n\s+- "shop\/\*\*"/);
      expect(block).not.toMatch(/^\s+paths:/m);
    }
  },
);

test("shop workflow includes the shop and shared dependencies on both events", () => {
  for (const event of ["push", "pull_request"]) {
    const block = eventBlock("shop", event);
    for (const path of [
      "shop/**",
      "pkg/**",
      "adapters/cloudflare/**",
      "package.json",
      "yarn.lock",
      ".github/workflows/shop.yml",
      ".github/scripts/preview-comment.mjs",
    ])
      expect(block).toContain(`"${path}"`);
  }
});

test("scheduled CodeQL remains enabled", () => {
  expect(eventBlock("codeql", "schedule")).toContain("cron:");
});
test("sandbox deployment is manual, main-only, and includes the entire asset bundle", () => {
  const workflow = readFileSync("../.github/workflows/shop.yml", "utf8");
  expect(workflow).toContain(
    "github.event_name == 'workflow_dispatch' && inputs.deploy_sandbox && github.ref == 'refs/heads/main'",
  );
  expect(workflow).toContain("needs: validate");
  expect(workflow).toContain("environment: shop-sandbox");
  for (const path of ["worker.js", "wrangler.json", "public/", "migrations/"])
    expect(workflow).toContain(`shop/.output/${path}`);
  expect(workflow).toContain("secrets.SHOP_CLOUDFLARE_API_TOKEN");
  expect(workflow).toContain('c.vars.SHOP_ENABLED!=="false"');
  expect(workflow).toContain('c.vars.SHOP_FULFILLMENT_ENABLED!=="false"');
});
test("deployment scripts importing the shop catalog have the package HTML helpers built", () => {
  const workflow = readFileSync("../.github/workflows/shop.yml", "utf8");
  for (const job of [
    "deploy-preview",
    "deploy-production-prelaunch",
    "deploy-production",
  ]) {
    const block = workflow.split(`  ${job}:`)[1].split(/^  [a-z-]+:/m)[0];
    expect(block).toContain("- run: yarn pkg:build");
    expect(block.indexOf("- run: yarn pkg:build")).toBeLessThan(
      block.indexOf("run: node scripts/") === -1
        ? block.indexOf("run: |")
        : block.indexOf("run: node scripts/"),
    );
  }
});
test("commerce previews deploy only trusted branch pushes after validation", () => {
  const workflow = readFileSync("../.github/workflows/shop.yml", "utf8");
  const preview = workflow
    .split("  deploy-preview:")[1]
    .split("  preview-comment:")[0];
  expect(preview).toContain("needs: validate");
  expect(preview).toContain("github.event_name == 'push'");
  expect(preview).toContain("github.ref != 'refs/heads/main'");
  expect(preview).toContain("github.repository == 'bascikdev/bascik'");
  expect(preview).toContain("name: shop-preview");
  expect(preview).not.toContain("pull_request_target");
  const deploy = readFileSync("scripts/deploy-preview.ts", "utf8");
  // Only the pull request's head commit deploys (shop/scripts/preview-target.ts).
  expect(deploy).toContain('sha: required("GITHUB_SHA")');
  expect(deploy).toContain('repository: "bascikdev/bascik"');
  expect(deploy).toContain('SHOP_MODE: "test"');
  expect(deploy).toContain("config.send_email?.length");
  expect(deploy).toContain("bascik-shop-pr-${pr}");
});
test("the comment job gets the shop's pull request, address and time from the deploy", () => {
  const workflow = readFileSync("../.github/workflows/shop.yml", "utf8");
  const [deploy, comment] = workflow
    .split("  deploy-preview:\n")[1]
    .split("  deploy-sandbox:\n")[0]
    .split("  preview-comment:\n");
  for (const line of [
    "pr: ${{ steps.deploy.outputs.pr }}",
    "preview-url: ${{ steps.deploy.outputs.url }}",
    "deployed-at: ${{ steps.deploy.outputs.deployed-at }}",
    "id: deploy",
  ])
    expect(deploy).toContain(` ${line}\n`);
  // After a failed deploy too: with the number, a half-made shop of a pull
  // request that closed meanwhile is removed.
  expect(comment).toContain(
    `if: "!cancelled() && needs.deploy-preview.outputs.pr != ''"\n`,
  );
  for (const line of [
    "needs: deploy-preview",
    "GITHUB_TOKEN: ${{ github.token }}",
    "BRANCH: ${{ github.ref_name }}",
    "SHA: ${{ github.sha }}",
    "PREVIEW_PR: ${{ needs.deploy-preview.outputs.pr }}",
    "SHOP_PREVIEW_URL: ${{ needs.deploy-preview.outputs.preview-url }}",
    "SHOP_DEPLOYED_AT: ${{ needs.deploy-preview.outputs.deployed-at }}",
    "run: node .github/scripts/preview-comment.mjs",
  ])
    expect(comment).toContain(` ${line}\n`);
});
test("main deployments cannot be cancelled by a later main push", () => {
  const workflow = readFileSync("../.github/workflows/shop.yml", "utf8");
  expect(workflow).toContain(
    "cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}",
  );
});
