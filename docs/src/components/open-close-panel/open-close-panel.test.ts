import { describe, it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The page /how-to/surfaces-spacing-motion shows this component's files as its demo's source. The page's code
// blocks are written in its Markdown (so search and llms.txt see them), so they must stay the same as the files.
describe("open-close-panel component", () => {
  const folder = join(process.cwd(), "src/components/open-close-panel");
  const page = join(process.cwd(), "content/how-to/surfaces-spacing-motion.md");

  for (const [marker, extension] of [
    ["open-close-html", "html"],
    ["open-close-css", "css"],
    ["open-close-ts", "ts"],
  ]) {
    it(`the page's ${marker} block is the component's .${extension} file`, async () => {
      const markdown = await readFile(page, "utf8");
      const block = markdown.match(
        new RegExp(
          `<!-- demo:${marker} -->\\n+\`\`\`\\w+\\n([\\s\\S]*?)\\n\`\`\``,
        ),
      );
      expect(block, `no ${marker} block`).not.toBeNull();
      const file = await readFile(
        join(folder, `open-close-panel.${extension}`),
        "utf8",
      );
      expect(block![1].trim()).toBe(file.trim());
    });
  }
});
