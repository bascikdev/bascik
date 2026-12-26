/**
 * Turns Markdown into an issue: a subject, the HTML body, and the plain-text body. Two sources:
 * a release's section of the repository CHANGELOG.md, or any Markdown file whose first line is `# Subject`.
 */
import { marked } from "marked";

export interface Issue {
  key: string;
  subject: string;
  html: string;
  text: string;
}

const SITE = "https://bascik.dev";

/**
 * Email apps have no page to resolve a link against, so site-relative links become full ones. An image
 * becomes its alt text: a picture on a server would tell that server the email was opened.
 */
function body(markdown: string): string {
  const html = marked.parse(markdown, { async: false, gfm: true });
  return (
    html
      .replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/gi, "$1")
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/href="\/(?!\/)/g, `href="${SITE}/`)
      .replace(/<a /g, '<a style="color:#18191b;" ')
      // The title sits at the top of the email's white panel, which has its own padding.
      .replace(/<h1>/g, '<h1 style="margin:0 0 12px;line-height:1.3;">')
      .replace(/<(h[2-6])>/g, '<$1 style="margin:24px 0 8px;line-height:1.3;">')
      // Short code stays on one line, or a phone splits `--events` between its dashes. Longer code may wrap.
      .replace(/<code>(?=[^<]{1,24}<)/g, '<code style="white-space:nowrap;">')
      .replace(
        /<code(?: style="([^"]*)")?>/g,
        '<code style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:0.9em;$1">',
      )
  );
}

/** The `## [version] - date` section of the changelog, without its heading. Null when there is none. */
export function changelogSection(
  changelog: string,
  version: string,
): string | null {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) return null;
  const length = lines
    .slice(start + 1)
    .findIndex((line) => /^## \[/.test(line));
  const section = lines.slice(
    start + 1,
    length === -1 ? undefined : start + 1 + length,
  );
  // Link reference definitions sit at the very end of the file; they are not part of the last section.
  return (
    section
      .filter((line) => !/^\[[^\]]+\]:\s/.test(line))
      .join("\n")
      .trim() || null
  );
}

export function releaseIssue(changelog: string, version: string): Issue {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version))
    throw new Error(`"${version}" is not a version such as 1.2.0`);
  const section = changelogSection(changelog, version);
  if (!section) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const markdown = `# Bascik ${version} is out\n\n${section}\n\nThe full release notes are at [bascik.dev/releases](${SITE}/releases). Update with \`npm install @bascik/bascik@latest\`.`;
  return {
    key: `release-${version.toLowerCase()}`,
    subject: `Bascik ${version} is out`,
    html: body(markdown),
    text: markdown,
  };
}

export function fileIssue(markdown: string, key: string): Issue {
  const subject = /^# (.+)$/m
    .exec(markdown.trimStart().split("\n")[0])?.[1]
    .trim();
  if (!subject)
    throw new Error("the first line must be the subject, as `# Subject`");
  return { key, subject, html: body(markdown), text: markdown.trim() };
}
