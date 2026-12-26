import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";
import type { BascikExtensionApi } from "../extension";

function getBascikExtension(): vscode.Extension<unknown> | undefined {
  return (
    vscode.extensions.getExtension("bascik.bascik-vscode") ??
    vscode.extensions.all.find(
      (ext) => ext.packageJSON?.name === "bascik-vscode",
    )
  );
}

function getWorkspaceFolder(name: string): vscode.WorkspaceFolder {
  const folder = vscode.workspace.workspaceFolders?.find(
    (candidate) => candidate.name === name,
  );
  assert.ok(folder, `Workspace folder ${name} should be open`);
  return folder;
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  message: string,
): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

/**
 * The language server publishes diagnostics after a document opens, not before it returns. Waits for one a
 * test expects and returns it.
 */
async function waitForDiagnostic(
  uri: vscode.Uri,
  predicate: (diagnostic: vscode.Diagnostic) => boolean,
  message: string,
): Promise<vscode.Diagnostic> {
  let found: vscode.Diagnostic | undefined;
  await waitFor(() => {
    found = vscode.languages.getDiagnostics(uri).find(predicate);
    return found !== undefined;
  }, message);
  return found!;
}

async function definitionsInFile(
  folderName: string,
  relativePath: string,
  needle: string,
): Promise<(vscode.Location | vscode.LocationLink)[]> {
  const folder = getWorkspaceFolder(folderName);
  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.file(path.join(folder.uri.fsPath, relativePath)),
  );
  const index = document.getText().indexOf(needle);
  assert.ok(index >= 0, `${relativePath} should contain ${needle}`);
  return vscode.commands.executeCommand<
    (vscode.Location | vscode.LocationLink)[]
  >(
    "vscode.executeDefinitionProvider",
    document.uri,
    document.positionAt(index + Math.max(1, Math.floor(needle.length / 2))),
  );
}

async function hoversInFile(
  folderName: string,
  relativePath: string,
  needle: string,
): Promise<vscode.Hover[]> {
  const folder = getWorkspaceFolder(folderName);
  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.file(path.join(folder.uri.fsPath, relativePath)),
  );
  const index = document.getText().indexOf(needle);
  assert.ok(index >= 0, `${relativePath} should contain ${needle}`);
  return vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    document.positionAt(index + Math.max(1, Math.floor(needle.length / 2))),
  );
}

function hoverMarkdown(hover: vscode.Hover): string {
  return hover.contents
    .map((content) => (typeof content === "string" ? content : content.value))
    .join("\n");
}

async function completionsInFile(
  folderName: string,
  relativePath: string,
  content: string,
  cursorOffset = content.length,
  triggerCharacter?: string,
): Promise<vscode.CompletionList> {
  const folder = getWorkspaceFolder(folderName);
  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.file(path.join(folder.uri.fsPath, relativePath)),
  );
  const originalContent = document.getText();
  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    document.uri,
    new vscode.Range(
      document.positionAt(0),
      document.positionAt(document.getText().length),
    ),
    content,
  );
  assert.ok(
    await vscode.workspace.applyEdit(edit),
    "Fixture edit should apply",
  );
  try {
    return await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      document.uri,
      document.positionAt(cursorOffset),
      triggerCharacter,
    );
  } finally {
    const restore = new vscode.WorkspaceEdit();
    restore.replace(
      document.uri,
      new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length),
      ),
      originalContent,
    );
    assert.ok(
      await vscode.workspace.applyEdit(restore),
      "Fixture restore should apply",
    );
  }
}

function bascikCompletionLabels(completions: vscode.CompletionList): string[] {
  return completions.items
    .filter((item) => item.detail === "Bascik component")
    .map((item) =>
      typeof item.label === "string" ? item.label : item.label.label,
    );
}

function completionLabel(item: vscode.CompletionItem): string {
  return typeof item.label === "string" ? item.label : item.label.label;
}

function locationUri(
  location: vscode.Location | vscode.LocationLink,
): vscode.Uri {
  return "targetUri" in location ? location.targetUri : location.uri;
}

function firstLocationPath(
  locations: (vscode.Location | vscode.LocationLink)[] | undefined,
): string | undefined {
  const first = locations?.[0];
  return first ? locationUri(first).fsPath : undefined;
}

const documentExtensions: Record<string, string> = {
  html: "html",
  css: "css",
  javascript: "js",
  typescript: "ts",
};
const temporaryDocumentUris: vscode.Uri[] = [];

// The language server only analyzes file: documents, so untitled buffers never receive diagnostics.
// Scoping rules apply to component files only, so those tests pass `directory: 'src/components'`.
async function openWorkspaceDocument(options: {
  language: string;
  content: string;
  directory?: string;
}): Promise<vscode.TextDocument> {
  const folder = getWorkspaceFolder("primary");
  const extension = documentExtensions[options.language] ?? options.language;
  const uri = vscode.Uri.file(
    path.join(
      folder.uri.fsPath,
      options.directory ?? "src",
      `tmp-doc-${temporaryDocumentUris.length}.${extension}`,
    ),
  );
  await vscode.workspace.fs.writeFile(uri, Buffer.from(options.content));
  temporaryDocumentUris.push(uri);
  const document = await vscode.workspace.openTextDocument(uri);
  // Diagnostics publish asynchronously after the open event; settle so absence assertions are meaningful.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return document;
}

suite("Extension Integration Suite", () => {
  suiteSetup(async () => {
    const ext = getBascikExtension();
    if (ext && !ext.isActive) {
      await ext.activate();
    }
  });

  suiteTeardown(async () => {
    for (const uri of temporaryDocumentUris) {
      try {
        await vscode.workspace.fs.delete(uri);
      } catch {}
    }
  });

  test("Extension is registered and active", () => {
    const ext = getBascikExtension();
    assert.ok(ext, "Extension bascik-vscode should be found");
    assert.strictEqual(ext.isActive, true, "Extension should be active");
  });

  suite("ComponentDefinitionProvider", () => {
    test("provides definition for top-level component tag", async () => {
      const locations = await definitionsInFile(
        "primary",
        "src/component-nav.html",
        "my-button",
      );

      assert.ok(
        locations && locations.length > 0,
        "Definition should be found",
      );
      const targetPath = firstLocationPath(locations)!.replace(/\\/g, "/");
      assert.ok(
        targetPath.endsWith("src/components/my-button.html"),
        `Expected location to end with src/components/my-button.html, got ${targetPath}`,
      );
    });

    test("provides definition for nested component tag", async () => {
      const locations = await definitionsInFile(
        "primary",
        "src/component-nav.html",
        "my-card",
      );

      assert.ok(
        locations && locations.length > 0,
        "Definition for nested component should be found",
      );
      const targetPath = firstLocationPath(locations)!.replace(/\\/g, "/");
      assert.ok(
        targetPath.endsWith("src/components/card/my-card.html"),
        `Expected location to end with src/components/card/my-card.html, got ${targetPath}`,
      );
    });

    test("provides definition for a component in a second configured components root", async () => {
      // bascik.config.ts in the fixture lists ['src/components', 'shared-components'].
      const locations = await definitionsInFile(
        "primary",
        "src/component-nav.html",
        "shared-pill",
      );

      assert.ok(
        locations && locations.length > 0,
        "Definition in the second root should be found",
      );
      const targetPath = firstLocationPath(locations)!.replace(/\\/g, "/");
      assert.ok(
        targetPath.endsWith("shared-components/shared-pill.html"),
        `Expected location to end with shared-components/shared-pill.html, got ${targetPath}`,
      );
    });

    test("returns undefined for built-in HTML element", async () => {
      const doc = await vscode.workspace.openTextDocument({
        language: "html",
        content: "<div><span>Hello</span></div>",
      });
      const pos = new vscode.Position(0, 2); // position inside 'div'
      const locations = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        doc.uri,
        pos,
      );

      assert.ok(
        !locations || locations.length === 0,
        "No definition should be provided for built-in element",
      );
    });

    test("returns undefined for unknown component tag", async () => {
      const doc = await vscode.workspace.openTextDocument({
        language: "html",
        content: "<unknown-widget></unknown-widget>",
      });
      const pos = new vscode.Position(0, 3); // position inside 'unknown-widget'
      const locations = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        doc.uri,
        pos,
      );

      assert.ok(
        !locations || locations.length === 0,
        "No definition should be provided for unknown component",
      );
    });

    for (const language of ["javascript", "typescript", "css"]) {
      test(`does not provide component definitions in ${language}`, async () => {
        const doc = await vscode.workspace.openTextDocument({
          language,
          content: "my-button",
        });
        const locations = await vscode.commands.executeCommand<
          vscode.Location[]
        >(
          "vscode.executeDefinitionProvider",
          doc.uri,
          new vscode.Position(0, 3),
        );
        assert.ok(!locations || locations.length === 0);
      });
    }

    test("isolates conflicting component names between workspace folders", async () => {
      const primary = await definitionsInFile(
        "primary",
        "src/component-nav.html",
        "conflict-card",
      );
      const secondary = await definitionsInFile(
        "secondary",
        "src/component-nav.html",
        "conflict-card",
      );
      assert.ok(
        firstLocationPath(primary)?.endsWith(
          path.join(
            "sample-workspace",
            "src",
            "components",
            "conflict-card.html",
          ),
        ),
      );
      assert.ok(
        firstLocationPath(secondary)?.endsWith(
          path.join(
            "secondary-workspace",
            "ui",
            "components",
            "conflict-card.html",
          ),
        ),
      );
    });

    test("resolves components relative to a nested Bascik project root", async () => {
      const locations = await definitionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "nested-widget",
      );
      assert.ok(
        locations && locations.length > 0,
        "Nested project definition should be found",
      );
      assert.ok(
        firstLocationPath(locations)?.endsWith(
          path.join(
            "nested-project",
            "src",
            "components",
            "nested-widget.html",
          ),
        ),
      );
    });

    test("uses the closest project root when component names overlap", async () => {
      const locations = await definitionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "conflict-card",
      );
      assert.ok(
        locations && locations.length > 0,
        "Nested conflicting definition should be found",
      );
      assert.ok(
        firstLocationPath(locations)?.endsWith(
          path.join(
            "nested-project",
            "src",
            "components",
            "conflict-card.html",
          ),
        ),
      );
    });
  });

  suite("ComponentHoverProvider", () => {
    test("describes a component from a nested Bascik project", async () => {
      const hovers = await hoversInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "nested-widget",
      );
      assert.ok(hovers && hovers.length > 0, "Component hover should be found");
      const markdown = hoverMarkdown(hovers[0]);
      assert.ok(markdown.includes("`<nested-widget>`"), markdown);
      assert.ok(
        markdown.includes("src/components/nested-widget.html"),
        markdown,
      );
      for (const prop of ["heading", "description", "label", "content"]) {
        assert.ok(markdown.includes(`\`${prop}\``), markdown);
      }
      assert.ok(
        markdown.includes("Nested&nbsp;widget&nbsp;documentation"),
        markdown,
      );
      assert.ok(markdown.includes("<unsafe\\>"), markdown);
      assert.ok(markdown.includes("Main&nbsp;widget&nbsp;heading."), markdown);
      assert.ok(markdown.includes("`actions`"), markdown);
      assert.ok(markdown.includes("`default`"), markdown);
      assert.ok(markdown.includes("**Includes:** styles, scripts"), markdown);
    });

    test("returns no hover for an unknown component", async () => {
      const folder = getWorkspaceFolder("primary");
      const document = await vscode.workspace.openTextDocument({
        language: "html",
        content: "<unknown-widget></unknown-widget>",
      });
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        document.uri,
        new vscode.Position(0, 4),
      );
      assert.ok(
        !hovers || hovers.length === 0,
        `Unexpected hover in ${folder.name}`,
      );
    });

    test("returns no hover for a built-in element", async () => {
      const document = await vscode.workspace.openTextDocument({
        language: "html",
        content: "<button>Save</button>",
      });
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        document.uri,
        new vscode.Position(0, 3),
      );
      assert.ok(
        !hovers ||
          hovers.every(
            (hover) => !hoverMarkdown(hover).includes("**Source:**"),
          ),
        "The Bascik component provider should not describe built-in elements",
      );
    });
  });

  suite("Find All References", () => {
    /** References at the given offset of a fixture file, as "relative/path:line" strings. */
    async function referencesAt(
      relativePath: string,
      position: vscode.Position,
    ): Promise<{ where: string[]; texts: string[] }> {
      const folder = getWorkspaceFolder("primary");
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(folder.uri.fsPath, relativePath)),
      );
      const locations =
        (await vscode.commands.executeCommand<vscode.Location[]>(
          "vscode.executeReferenceProvider",
          document.uri,
          position,
        )) ?? [];
      const texts: string[] = [];
      for (const location of locations) {
        const target = await vscode.workspace.openTextDocument(location.uri);
        texts.push(target.getText(location.range));
      }
      return {
        where: locations.map(
          (location) =>
            `${path.relative(folder.uri.fsPath, location.uri.fsPath).replace(/\\/g, "/")}:${location.range.start.line}`,
        ),
        texts,
      };
    }

    test("lists a component's usages from the first line of its own file", async () => {
      const { where, texts } = await referencesAt(
        "src/components/my-button.html",
        new vscode.Position(0, 0),
      );
      assert.ok(where.includes("src/component-nav.html:0"), where.join(", "));
      assert.ok(
        where.includes("src/unclosed-component.html:1"),
        where.join(", "),
      );
      // VS Code asks with includeDeclaration, so the component file's first line is listed too. VS Code sorts
      // the list by file itself.
      const declaration = where.indexOf("src/components/my-button.html:0");
      assert.ok(declaration >= 0, where.join(", "));
      assert.ok(
        texts.every(
          (text, index) => index === declaration || text === "my-button",
        ),
        texts.join(", "),
      );
    });

    test("lists the same usages from a usage tag", async () => {
      const fromUsage = await referencesAt(
        "src/component-nav.html",
        new vscode.Position(0, 3),
      );
      const fromFile = await referencesAt(
        "src/components/my-button.html",
        new vscode.Position(0, 0),
      );
      assert.deepStrictEqual(fromUsage.where, fromFile.where);
    });

    test("returns nothing for a built-in element", async () => {
      const { where } = await referencesAt(
        "src/unclosed-component.html",
        new vscode.Position(0, 2),
      );
      assert.deepStrictEqual(where, []);
    });

    test("drops a deleted page even though listing it left its model open", async () => {
      const folder = getWorkspaceFolder("primary");
      const pageUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src/refs-deleted-page.html"),
      );
      const listed = async () =>
        (
          await referencesAt(
            "src/components/my-button.html",
            new vscode.Position(0, 0),
          )
        ).where.includes("src/refs-deleted-page.html:0");
      /** Polls for up to 5 s: the editor reports file changes to the server after a short delay. */
      const settle = async (expected: boolean, message: string) => {
        const deadline = Date.now() + 5000;
        while ((await listed()) !== expected) {
          if (Date.now() > deadline) assert.fail(message);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };
      await vscode.workspace.fs.writeFile(
        pageUri,
        Buffer.from("<my-button></my-button>\n"),
      );
      try {
        // referencesAt opens every listed file, as Peek and the References panel do, so the page's model
        // stays open after the delete below.
        await settle(true, "the new page should be listed");
        await vscode.workspace.fs.delete(pageUri);
        await settle(false, "the deleted page should no longer be listed");
      } finally {
        try {
          await vscode.workspace.fs.delete(pageUri);
        } catch {
          // Already deleted.
        }
      }
    });
  });

  suite("ComponentCompletionItemProvider", () => {
    test("suggests components matching a partial opening tag", async () => {
      const completions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<my-",
      );
      assert.deepStrictEqual(bascikCompletionLabels(completions), [
        "my-button",
        "my-card",
      ]);
    });

    test('filters on the leading "<" that the replacement range covers', async () => {
      // The range replaces "<my-", so VS Code filters the typed "<my-" against filterText.
      // Without the "<", the editor hides every item even though the provider returned it.
      const completions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<my-",
      );
      const items = completions.items.filter(
        (item) => item.detail === "Bascik component",
      );
      assert.ok(items.length > 0, "Expected component items");
      for (const item of items) {
        assert.strictEqual(item.filterText, `<${completionLabel(item)}`);
      }
    });

    test("includes components from every configured root", async () => {
      const completions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<shared-",
      );
      assert.ok(bascikCompletionLabels(completions).includes("shared-pill"));
    });

    test("uses the closest nested project component index", async () => {
      const completions = await completionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "<",
      );
      const labels = bascikCompletionLabels(completions);
      assert.ok(labels.includes("nested-widget"));
      assert.ok(labels.includes("conflict-card"));
      assert.ok(!labels.includes("my-button"));
    });

    test("uses metadata documentation and a paired default-slot snippet", async () => {
      const completions = await completionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "<nested-",
      );
      const item = completions.items.find(
        (candidate) => completionLabel(candidate) === "nested-widget",
      );
      assert.ok(item);
      const documentation =
        typeof item.documentation === "string"
          ? item.documentation
          : item.documentation?.value;
      assert.ok(
        documentation?.includes("Nested&nbsp;widget&nbsp;documentation"),
      );
      assert.ok(documentation?.includes("<unsafe\\>"));
      assert.ok(documentation?.includes("Main&nbsp;widget&nbsp;heading."));
      assert.ok(item.insertText instanceof vscode.SnippetString);
      assert.strictEqual(
        item.insertText.value,
        "<nested-widget>$0</nested-widget>",
      );
    });

    test("completes non-slot components as self-closing void elements", async () => {
      const completions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<my-b",
      );
      const item = completions.items.find(
        (candidate) => completionLabel(candidate) === "my-button",
      );
      assert.ok(item);
      assert.ok(item.insertText instanceof vscode.SnippetString);
      assert.strictEqual(item.insertText.value, "<my-button />$0");
    });

    test("suggests inferred props inside a component opening tag", async () => {
      const completions = await completionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "<nested-widget ",
      );
      const labels = completions.items.map(completionLabel);
      for (const prop of ["heading", "description", "label", "content"]) {
        assert.ok(
          labels.includes(`data-bascik-prop-${prop}`),
          labels.join(", "),
        );
      }
    });

    test("does not suggest props already present on the opening tag", async () => {
      const completions = await completionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        '<nested-widget data-bascik-prop-heading="Example" ',
      );
      assert.ok(
        !completions.items
          .map(completionLabel)
          .includes("data-bascik-prop-heading"),
      );
    });

    test("suggests named slots inside a component body", async () => {
      const completions = await completionsInFile(
        "primary",
        "nested-project/src/pages/index.html",
        "<nested-widget>\n  <div ",
      );
      assert.ok(
        completions.items
          .map(completionLabel)
          .includes('data-bascik-slot="actions"'),
      );
    });

    test("isolates suggestions between workspace folders", async () => {
      const primary = bascikCompletionLabels(
        await completionsInFile(
          "primary",
          "src/component-nav.html",
          "<shared-",
        ),
      );
      const secondary = bascikCompletionLabels(
        await completionsInFile(
          "secondary",
          "src/component-nav.html",
          "<shared-",
        ),
      );
      assert.ok(primary.includes("shared-pill"));
      assert.ok(!secondary.includes("shared-pill"));
    });

    test("suggests component-demo and its inferred props on manual completion", async () => {
      const componentCompletions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<comp",
        5,
        undefined,
      );
      const labels = bascikCompletionLabels(componentCompletions);
      assert.ok(
        labels.includes("component-demo"),
        `labels: ${labels.join(", ")}`,
      );

      const propCompletions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<component-demo ",
        16,
        " ",
      );
      const propLabels = propCompletions.items.map(completionLabel);
      assert.ok(
        propLabels.includes("data-bascik-prop-file"),
        `prop labels: ${propLabels.join(", ")}`,
      );
    });

    test("suggests mutually exclusive script directives on <script > tags with updated guidance", async () => {
      const scriptCompletions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<script ",
        8,
        " ",
      );
      const scriptLabels = scriptCompletions.items.map(completionLabel);
      for (const dir of [
        "data-bascik-build",
        "data-bascik-routes",
        "data-bascik-server",
        "data-bascik-stream",
      ]) {
        assert.ok(
          scriptLabels.includes(dir),
          `Expected ${dir} in script completions`,
        );
      }

      const buildItem = scriptCompletions.items.find(
        (i) => completionLabel(i) === "data-bascik-build",
      );
      assert.ok(
        buildItem?.documentation,
        "Expected documentation for data-bascik-build",
      );
      const buildDoc =
        buildItem.documentation instanceof vscode.MarkdownString
          ? buildItem.documentation.value
          : String(buildItem.documentation);
      assert.ok(
        buildDoc.includes(
          "The default exported handler function returns HTML markup that replaces this script tag in the generated HTML.",
        ),
        `Expected updated build doc, got: ${buildDoc}`,
      );

      const routesItem = scriptCompletions.items.find(
        (i) => completionLabel(i) === "data-bascik-routes",
      );
      assert.ok(
        routesItem?.documentation,
        "Expected documentation for data-bascik-routes",
      );
      const routesDoc =
        routesItem.documentation instanceof vscode.MarkdownString
          ? routesItem.documentation.value
          : String(routesItem.documentation);
      assert.ok(
        routesDoc.includes(
          "The default exported handler function returns an array of dynamic route parameters to generate multiple pages from a template.",
        ),
        `Expected updated routes doc, got: ${routesDoc}`,
      );

      // If one directive exists, none should be suggested
      const existingCompletions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<script data-bascik-build ",
        26,
        " ",
      );
      const existingLabels = existingCompletions.items.map(completionLabel);
      for (const dir of [
        "data-bascik-build",
        "data-bascik-routes",
        "data-bascik-server",
        "data-bascik-stream",
      ]) {
        assert.ok(
          !existingLabels.includes(dir),
          `Did not expect ${dir} when build directive is already present`,
        );
      }
    });

    test("suggests script shorthands (<bascik-...) expanding to complete script blocks", async () => {
      const shorthandCompletions = await completionsInFile(
        "primary",
        "src/component-nav.html",
        "<bascik-",
        8,
        "-",
      );
      const labels = shorthandCompletions.items.map(completionLabel);
      for (const shorthand of [
        "bascik-build",
        "bascik-routes",
        "bascik-server",
        "bascik-stream",
      ]) {
        assert.ok(
          labels.includes(shorthand),
          `Expected ${shorthand} in completions`,
        );
      }

      const buildShorthand = shorthandCompletions.items.find(
        (i) => completionLabel(i) === "bascik-build",
      );
      assert.ok(buildShorthand, "Expected bascik-build item");
      assert.strictEqual(buildShorthand.filterText, "<bascik-build");
      const buildInsert =
        buildShorthand.insertText instanceof vscode.SnippetString
          ? buildShorthand.insertText.value
          : String(buildShorthand.insertText);
      assert.strictEqual(
        buildInsert,
        "<script data-bascik-build>\n  export default async function () {\n    return `$0`;\n  }\n</script>",
      );

      const routesShorthand = shorthandCompletions.items.find(
        (i) => completionLabel(i) === "bascik-routes",
      );
      assert.ok(routesShorthand, "Expected bascik-routes item");
      const routesInsert =
        routesShorthand.insertText instanceof vscode.SnippetString
          ? routesShorthand.insertText.value
          : String(routesShorthand.insertText);
      assert.strictEqual(
        routesInsert,
        "<script data-bascik-routes>\n  export default async function () {\n    return [\n      $0\n    ];\n  }\n</script>",
      );

      const serverShorthand = shorthandCompletions.items.find(
        (i) => completionLabel(i) === "bascik-server",
      );
      assert.ok(serverShorthand, "Expected bascik-server item");
      const serverInsert =
        serverShorthand.insertText instanceof vscode.SnippetString
          ? serverShorthand.insertText.value
          : String(serverShorthand.insertText);
      assert.strictEqual(
        serverInsert,
        "<script data-bascik-server>\n  export default async function (request, context, { signal }) {\n    return `$0`;\n  }\n</script>",
      );

      const streamShorthand = shorthandCompletions.items.find(
        (i) => completionLabel(i) === "bascik-stream",
      );
      assert.ok(streamShorthand, "Expected bascik-stream item");
      const streamInsert =
        streamShorthand.insertText instanceof vscode.SnippetString
          ? streamShorthand.insertText.value
          : String(streamShorthand.insertText);
      assert.strictEqual(
        streamInsert,
        "<script data-bascik-stream>\n  export default async function (request, context, { signal }) {\n    return `$0`;\n  }\n</script>",
      );
    });

    for (const [context, cursorOffset] of [
      ['<div data-value="<my-">', 21],
      ["</my-", 5],
      ["<!-- <my- -->", 9],
      ['<script>const value = "<my-";</script>', 27],
      ['<style>.example { content: "<my-"; }</style>', 31],
    ] as const) {
      test(`does not suggest components in invalid context: ${context}`, async () => {
        const completions = await completionsInFile(
          "primary",
          "src/component-nav.html",
          context,
          cursorOffset,
        );
        assert.deepStrictEqual(bascikCompletionLabels(completions), []);
      });
    }
  });

  suite("Script Import Definitions", () => {
    const fixtureUri = vscode.Uri.file(
      path.join(
        getWorkspaceFolder("primary").uri.fsPath,
        "src",
        "script-import-nav.html",
      ),
    );

    const definitionInside = async (
      needle: string,
    ): Promise<vscode.Location[]> => {
      assert.ok(fixtureUri, "Workspace folder should be open");
      const doc = await vscode.workspace.openTextDocument(fixtureUri);
      const text = doc.getText();
      // A formatter may have rewritten the fixture's quotes, so match either style.
      const index =
        [needle, needle.replaceAll("'", '"')]
          .map((candidate) => text.indexOf(candidate))
          .find((found) => found >= 0) ?? -1;
      assert.ok(index >= 0, `Fixture should contain ${needle}`);
      // Position the cursor a few characters before the end of the needle so it
      // lands inside the specifier string or attribute value.
      const position = doc.positionAt(index + needle.length - 3);
      return vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        doc.uri,
        position,
      );
    };

    const assertNavHelper = (locations: vscode.Location[] | undefined) => {
      assert.ok(
        locations && locations.length > 0,
        "Definition should be found",
      );
      const targetPath = locationUri(locations[0]).fsPath.replace(/\\/g, "/");
      assert.ok(
        targetPath.endsWith("src/lib/nav-helper.ts"),
        `Expected location to end with src/lib/nav-helper.ts, got ${targetPath}`,
      );
    };

    test("provides definition for relative import in data-bascik-build script", async () => {
      const locations = await definitionInside(
        "helperFn } from './lib/nav-helper.ts'",
      );
      assertNavHelper(locations);
    });

    test("provides definition for relative import in data-bascik-server script", async () => {
      const locations = await definitionInside(
        "serverHelper } from './lib/nav-helper.ts'",
      );
      assertNavHelper(locations);
    });

    test("provides definition for parent-relative inline import", async () => {
      assertNavHelper(
        await definitionInside(
          "parentHelper } from '../src/lib/nav-helper.ts'",
        ),
      );
    });

    test("provides definition for src attribute on data-bascik-build script", async () => {
      const locations = await definitionInside(
        '<script data-bascik-build src="./lib/nav-helper.ts">',
      );
      assertNavHelper(locations);
    });

    test("provides definition for src attribute on data-bascik-server script", async () => {
      const locations = await definitionInside(
        '<script data-bascik-server src="./lib/nav-helper.ts">',
      );
      assertNavHelper(locations);
    });

    test("provides definition for dynamic import in data-bascik-build script", async () => {
      const locations = await definitionInside(
        "await import('./lib/nav-helper.ts')",
      );
      assertNavHelper(locations);
    });

    test("provides definition for export-from in data-bascik-routes with closing-tag whitespace", async () => {
      const locations = await definitionInside(
        "routeHelper } from './lib/nav-helper.ts'",
      );
      assertNavHelper(locations);
    });

    test("provides definition for unquoted relative src", async () => {
      const locations = await definitionInside(
        "<script data-bascik-build src=./lib/nav-helper.ts>",
      );
      assertNavHelper(locations);
    });

    test("provides definition for a bare path src resolved relative to the document", async () => {
      const locations = await definitionInside(
        "<script data-bascik-routes src=lib/nav-helper.ts>",
      );
      assertNavHelper(locations);
    });

    test("provides definition for parent-relative src", async () => {
      const locations = await definitionInside(
        "<script data-bascik-server src=../src/lib/nav-helper.ts>",
      );
      assertNavHelper(locations);
    });

    test("returns no definition for a missing relative target", async () => {
      const locations = await definitionInside("./lib/missing-helper.ts");
      assert.ok(
        !locations || locations.length === 0,
        "No definition for missing target",
      );
    });

    for (const nonCodeImport of [
      "// import './lib/nav-helper.ts'",
      `\"import('./lib/nav-helper.ts')\"`,
      "`import('./lib/nav-helper.ts')`",
      "/import\\(['\"]\\.\\/lib\\/nav-helper\\.ts['\"]\\)/",
      `if (ready) /import\\(['"]\\.\\/lib\\/nav-helper\\.ts['"]\\)/`,
      `{ markReady(); } /import\\(['"]\\.\\.\\/lib\\/nav-helper\\.ts['"]\\)/`,
      "obj.import('./lib/nav-helper.ts')",
    ]) {
      test(`returns no definition for non-code import ${nonCodeImport}`, async () => {
        const locations = await definitionInside(nonCodeImport);
        assert.ok(
          !locations || locations.length === 0,
          "No definition for non-code import",
        );
      });
    }

    test("returns no definition for bare specifier in data-bascik-build script", async () => {
      const locations = await definitionInside("from 'node:fs/promises'");
      assert.ok(
        !locations || locations.length === 0,
        "No definition for bare specifier",
      );
    });

    test("returns no definition for relative import in client script", async () => {
      const locations = await definitionInside(
        "clientHelper } from './lib/nav-helper.ts'",
      );
      assert.ok(
        !locations || locations.length === 0,
        "No definition for client script import",
      );
    });

    test("returns no definition for src on a client script", async () => {
      const locations = await definitionInside(
        '<script src="./lib/nav-helper.ts">',
      );
      assert.ok(!locations || locations.length === 0);
    });

    test("returns no definition for alias import in a client script", async () => {
      const locations = await definitionInside(
        "clientAliasHelper } from '@/lib/nav-helper.ts'",
      );
      assert.ok(!locations || locations.length === 0);
    });
  });

  suite("Script Import Definitions: import-root alias (@/)", () => {
    const fixtureUri = vscode.Uri.file(
      path.join(
        getWorkspaceFolder("primary").uri.fsPath,
        "src",
        "script-import-alias.html",
      ),
    );

    const definitionInside = async (
      needle: string,
    ): Promise<vscode.Location[]> => {
      assert.ok(fixtureUri, "Workspace folder should be open");
      const doc = await vscode.workspace.openTextDocument(fixtureUri);
      const text = doc.getText();
      // A formatter may have rewritten the fixture's quotes, so match either style.
      const index =
        [needle, needle.replaceAll("'", '"')]
          .map((candidate) => text.indexOf(candidate))
          .find((found) => found >= 0) ?? -1;
      assert.ok(index >= 0, `Fixture should contain ${needle}`);
      const position = doc.positionAt(index + needle.length - 3);
      return vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        doc.uri,
        position,
      );
    };

    const assertNavHelper = (locations: vscode.Location[] | undefined) => {
      assert.ok(
        locations && locations.length > 0,
        "Definition should be found",
      );
      const targetPath = locationUri(locations[0]).fsPath.replace(/\\/g, "/");
      assert.ok(
        targetPath.endsWith("src/lib/nav-helper.ts"),
        `Expected location to end with src/lib/nav-helper.ts, got ${targetPath}`,
      );
    };

    test("resolves @/ import in data-bascik-build against the import root", async () => {
      assertNavHelper(
        await definitionInside("aliasHelper } from '@/lib/nav-helper.ts'"),
      );
    });

    test("returns no definition for a leading-slash import (it is a compile error, not an alias)", async () => {
      const locations = await definitionInside(
        "slashHelper } from '/lib/nav-helper.ts'",
      );
      assert.ok(
        !locations || locations.length === 0,
        "No definition for leading-slash specifier",
      );
    });

    test("resolves @/ export-from in data-bascik-routes", async () => {
      assertNavHelper(
        await definitionInside("aliasRouteHelper } from '@/lib/nav-helper.ts'"),
      );
    });

    test("resolves @/ dynamic import", async () => {
      assertNavHelper(
        await definitionInside("await import('@/lib/nav-helper.ts')"),
      );
    });

    test('resolves src="@/…" on a build script', async () => {
      assertNavHelper(
        await definitionInside(
          '<script data-bascik-build src="@/lib/nav-helper.ts">',
        ),
      );
    });

    test("returns no definition for a leading-slash src= on a server script", async () => {
      const locations = await definitionInside(
        '<script data-bascik-server src="/lib/nav-helper.ts">',
      );
      assert.ok(
        !locations || locations.length === 0,
        "No definition for leading-slash src",
      );
    });

    test("isolates import roots between workspace folders", async () => {
      const locations = await definitionsInFile(
        "secondary",
        "src/script-import-alias.html",
        "@/lib/nav-helper.ts",
      );
      assert.ok(
        locationUri(locations[0]).fsPath.endsWith(
          path.join("secondary-workspace", "app", "lib", "nav-helper.ts"),
        ),
      );
    });

    test("reports an Error diagnostic for each leading-slash specifier and src= in Bascik scripts, naming the @/ fix", async () => {
      assert.ok(fixtureUri, "Workspace folder should be open");
      const doc = await vscode.workspace.openTextDocument(fixtureUri);
      // The fixture was already opened by the definition tests above, so
      // onDidOpenTextDocument will not fire again. Show it to trigger the
      // active-editor refresh path and then poll briefly.
      await vscode.window.showTextDocument(doc);
      let diagnostics = vscode.languages.getDiagnostics(doc.uri);
      for (
        let i = 0;
        i < 20 &&
        !diagnostics.some((d) => d.code === "leading-slash-specifier");
        i++
      ) {
        await new Promise((r) => setTimeout(r, 50));
        diagnostics = vscode.languages.getDiagnostics(doc.uri);
      }
      const slashDiags = diagnostics.filter(
        (d) => d.code === "leading-slash-specifier",
      );
      assert.strictEqual(
        slashDiags.length,
        2,
        `Expected exactly 2 leading-slash diagnostics, got ${slashDiags.length}`,
      );
      for (const d of slashDiags) {
        assert.strictEqual(d.severity, vscode.DiagnosticSeverity.Error);
        assert.ok(d.message.includes("'/lib/nav-helper.ts'"), d.message);
        assert.ok(d.message.includes("'@/lib/nav-helper.ts'"), d.message);
        assert.ok(d.message.includes("'./lib/nav-helper.ts'"), d.message);
      }
      const text = doc.getText();
      const flagged = slashDiags.map((d) =>
        text.slice(doc.offsetAt(d.range.start), doc.offsetAt(d.range.end)),
      );
      assert.ok(
        flagged.every((f) => f === "/lib/nav-helper.ts"),
        `Ranges should cover the specifier, got ${JSON.stringify(flagged)}`,
      );
      // The client <script type="module"> with '/lib/client-root.js' must not be flagged.
      assert.ok(
        !diagnostics.some((d) => d.message.includes("client-root.js")),
        "Client script leading slash must not be flagged",
      );
    });

    test("does not treat a scoped package as an alias", async () => {
      const locations = await definitionInside("from '@scope/nav-helper.ts'");
      assert.ok(
        !locations || locations.length === 0,
        "No definition for scoped package",
      );
    });

    test("returns no definition for a missing alias target", async () => {
      const locations = await definitionInside("'@/lib/missing-helper.ts'");
      assert.ok(
        !locations || locations.length === 0,
        "No definition for missing alias target",
      );
    });
  });

  suite("Project cache lifecycle", () => {
    test("invalidates component discovery after creating and deleting a component", async () => {
      const folder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "components", "cache-widget.html"),
      );
      const usageUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "cache-widget-usage.html"),
      );
      await vscode.workspace.fs.writeFile(
        usageUri,
        Buffer.from("<cache-widget></cache-widget>"),
      );

      try {
        await vscode.workspace.fs.writeFile(
          componentUri,
          Buffer.from("<p>Cache fixture</p>"),
        );
        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "src/cache-widget-usage.html",
            "cache-widget",
          );
          return firstLocationPath(locations) === componentUri.fsPath;
        }, "Created component should become discoverable");

        await vscode.workspace.fs.delete(componentUri);
        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "src/cache-widget-usage.html",
            "cache-widget",
          );
          return !locations || locations.length === 0;
        }, "Deleted component should leave the discovery cache");
      } finally {
        try {
          await vscode.workspace.fs.delete(componentUri);
        } catch {}
        try {
          await vscode.workspace.fs.delete(usageUri);
        } catch {}
      }
    });

    test("uses open HTML contents and restores disk usage after close", async () => {
      const folder = getWorkspaceFolder("primary");
      const usageUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "cache-prop-usage.html"),
      );
      const componentUri = vscode.Uri.file(
        path.join(
          folder.uri.fsPath,
          "src",
          "components",
          "attribute-card.html",
        ),
      );
      await vscode.workspace.fs.writeFile(
        usageUri,
        Buffer.from("<attribute-card></attribute-card>"),
      );

      try {
        await vscode.workspace.openTextDocument(componentUri);
        await waitFor(
          () =>
            vscode.languages
              .getDiagnostics(componentUri)
              .some((diagnostic) =>
                diagnostic.message.includes(
                  'data-bascik-attr-href references prop "link"',
                ),
              ),
          "Missing prop diagnostic should be present initially",
        );

        const usage = await vscode.workspace.openTextDocument(usageUri);
        const editor = await vscode.window.showTextDocument(usage);
        await editor.edit((edit) =>
          edit.replace(
            new vscode.Range(
              usage.positionAt(0),
              usage.positionAt(usage.getText().length),
            ),
            '<attribute-card data-bascik-prop-link="/docs"></attribute-card>',
          ),
        );
        await waitFor(
          () =>
            !vscode.languages
              .getDiagnostics(componentUri)
              .some((diagnostic) =>
                diagnostic.message.includes(
                  'data-bascik-attr-href references prop "link"',
                ),
              ),
          "Open usage buffer should satisfy the prop diagnostic",
        );

        await vscode.commands.executeCommand(
          "workbench.action.revertAndCloseActiveEditor",
        );
        await waitFor(
          () =>
            vscode.languages
              .getDiagnostics(componentUri)
              .some((diagnostic) =>
                diagnostic.message.includes(
                  'data-bascik-attr-href references prop "link"',
                ),
              ),
          "Closing the buffer should restore disk-backed prop usage",
        );
      } finally {
        try {
          await vscode.workspace.fs.delete(usageUri);
        } catch {}
      }
    });

    test("updates component discovery after a component rename", async () => {
      const folder = getWorkspaceFolder("primary");
      const oldUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "components", "rename-old.html"),
      );
      const newUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "components", "rename-new.html"),
      );
      const usageUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "rename-usage.html"),
      );
      await vscode.workspace.fs.writeFile(oldUri, Buffer.from("<p>Old</p>"));
      await vscode.workspace.fs.writeFile(
        usageUri,
        Buffer.from("<rename-old></rename-old><rename-new></rename-new>"),
      );

      try {
        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "src/rename-usage.html",
            "rename-old",
          );
          return firstLocationPath(locations) === oldUri.fsPath;
        }, "Original component should be discoverable");
        await vscode.workspace.fs.rename(oldUri, newUri);
        await waitFor(async () => {
          const oldLocations = await definitionsInFile(
            "primary",
            "src/rename-usage.html",
            "rename-old",
          );
          const newLocations = await definitionsInFile(
            "primary",
            "src/rename-usage.html",
            "rename-new",
          );
          return (
            (!oldLocations || oldLocations.length === 0) &&
            firstLocationPath(newLocations) === newUri.fsPath
          );
        }, "Renamed component should replace its old cache entry");
      } finally {
        for (const uri of [oldUri, newUri, usageUri]) {
          try {
            await vscode.workspace.fs.delete(uri);
          } catch {}
        }
      }
    });

    test("discovers and removes a nested project config at runtime", async () => {
      const folder = getWorkspaceFolder("primary");
      const projectRoot = path.join(folder.uri.fsPath, "runtime-project");
      const configUri = vscode.Uri.file(
        path.join(projectRoot, "bascik.config.ts"),
      );
      const componentUri = vscode.Uri.file(
        path.join(projectRoot, "ui", "runtime-widget.html"),
      );
      const usageUri = vscode.Uri.file(path.join(projectRoot, "index.html"));
      await vscode.workspace.fs.createDirectory(
        vscode.Uri.file(path.dirname(componentUri.fsPath)),
      );
      await vscode.workspace.fs.writeFile(
        componentUri,
        Buffer.from("<p>Runtime</p>"),
      );
      await vscode.workspace.fs.writeFile(
        usageUri,
        Buffer.from("<runtime-widget></runtime-widget>"),
      );

      try {
        await vscode.workspace.fs.writeFile(
          configUri,
          Buffer.from("export default { directory: { components: 'ui' } };"),
        );
        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "runtime-project/index.html",
            "runtime-widget",
          );
          return firstLocationPath(locations) === componentUri.fsPath;
        }, "Nested config should establish a project state");

        await vscode.workspace.fs.delete(configUri);
        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "runtime-project/index.html",
            "runtime-widget",
          );
          return !locations || locations.length === 0;
        }, "Deleting nested config should remove its project state");
      } finally {
        try {
          await vscode.workspace.fs.delete(vscode.Uri.file(projectRoot), {
            recursive: true,
          });
        } catch {}
      }
    });

    for (const ignoredDirectory of ["node_modules", "dist", ".git"]) {
      test(`ignores nested configs under ${ignoredDirectory}`, async () => {
        const folder = getWorkspaceFolder("primary");
        const root = path.join(
          folder.uri.fsPath,
          ignoredDirectory,
          "ignored-project",
        );
        const usageUri = vscode.Uri.file(path.join(root, "index.html"));
        await vscode.workspace.fs.createDirectory(
          vscode.Uri.file(path.join(root, "ui")),
        );
        await vscode.workspace.fs.writeFile(
          vscode.Uri.file(path.join(root, "bascik.config.ts")),
          Buffer.from("export default { directory: { components: 'ui' } };"),
        );
        await vscode.workspace.fs.writeFile(
          vscode.Uri.file(path.join(root, "ui", "ignored-widget.html")),
          Buffer.from("<p>Ignored</p>"),
        );
        await vscode.workspace.fs.writeFile(
          usageUri,
          Buffer.from("<ignored-widget></ignored-widget>"),
        );
        try {
          const document = await vscode.workspace.openTextDocument(usageUri);
          const locations = await vscode.commands.executeCommand<
            vscode.Location[]
          >(
            "vscode.executeDefinitionProvider",
            document.uri,
            new vscode.Position(0, 3),
          );
          assert.ok(!locations || locations.length === 0);
        } finally {
          try {
            await vscode.workspace.fs.delete(vscode.Uri.file(root), {
              recursive: true,
            });
          } catch {}
        }
      });
    }

    test("rebuilds configured component and import roots after config changes", async () => {
      const folder = getWorkspaceFolder("primary");
      const configUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "bascik.config.ts"),
      );
      const usageUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "cache-config-usage.html"),
      );
      const externalRoot = path.join(
        folder.uri.fsPath,
        "..",
        "cache-external-components",
      );
      const externalComponentUri = vscode.Uri.file(
        path.join(externalRoot, "external-widget.html"),
      );
      const alternateImportUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "alternate-imports", "cache-helper.ts"),
      );
      const originalConfig = await vscode.workspace.fs.readFile(configUri);

      await vscode.workspace.fs.createDirectory(vscode.Uri.file(externalRoot));
      await vscode.workspace.fs.createDirectory(
        vscode.Uri.file(path.dirname(alternateImportUri.fsPath)),
      );
      await vscode.workspace.fs.writeFile(
        externalComponentUri,
        Buffer.from("<p>External component</p>"),
      );
      await vscode.workspace.fs.writeFile(
        alternateImportUri,
        Buffer.from("export const cacheHelper = true;"),
      );
      await vscode.workspace.fs.writeFile(
        usageUri,
        Buffer.from(
          '<external-widget></external-widget>\n<script data-bascik-build>import { cacheHelper } from "@/cache-helper.ts";</script>',
        ),
      );

      try {
        const escapedRoot = externalRoot
          .replace(/\\/g, "\\\\")
          .replace(/'/g, "\\'");
        await vscode.workspace.fs.writeFile(
          configUri,
          Buffer.from(
            `export default { directory: { components: '${escapedRoot}' }, scripts: { importRoot: 'alternate-imports' } };`,
          ),
        );

        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "src/cache-config-usage.html",
            "external-widget",
          );
          return firstLocationPath(locations) === externalComponentUri.fsPath;
        }, "Changed component root should be discovered");
        await waitFor(async () => {
          const locations = await definitionsInFile(
            "primary",
            "src/cache-config-usage.html",
            "@/cache-helper.ts",
          );
          return firstLocationPath(locations) === alternateImportUri.fsPath;
        }, "Changed import root should be used");
      } finally {
        await vscode.workspace.fs.writeFile(configUri, originalConfig);
        try {
          await vscode.workspace.fs.delete(usageUri);
        } catch {}
        try {
          await vscode.workspace.fs.delete(vscode.Uri.file(externalRoot), {
            recursive: true,
          });
        } catch {}
        try {
          await vscode.workspace.fs.delete(
            vscode.Uri.file(path.dirname(alternateImportUri.fsPath)),
            { recursive: true },
          );
        } catch {}
      }

      await waitFor(async () => {
        const locations = await definitionsInFile(
          "primary",
          "src/component-nav.html",
          "my-button",
        );
        return (
          firstLocationPath(locations)?.endsWith(
            path.join("src", "components", "my-button.html"),
          ) ?? false
        );
      }, "Restored config should rebuild the original component root");
    });

    test("clears diagnostics and recreates state when a workspace folder is removed and added", async () => {
      const secondary = getWorkspaceFolder("secondary");
      const secondaryIndex =
        vscode.workspace.workspaceFolders?.findIndex(
          (folder) => folder.name === "secondary",
        ) ?? -1;
      assert.ok(secondaryIndex >= 0);
      const diagnosticUri = vscode.Uri.file(
        path.join(secondary.uri.fsPath, "src", "cache-folder-lifecycle.html"),
      );
      await vscode.workspace.fs.writeFile(
        diagnosticUri,
        Buffer.from(
          "<script data-bascik-build data-bascik-server>console.log(1)</script>",
        ),
      );

      try {
        await vscode.workspace.openTextDocument(diagnosticUri);
        await waitFor(
          () => vscode.languages.getDiagnostics(diagnosticUri).length > 0,
          "Fixture should receive diagnostics before folder removal",
        );
        assert.strictEqual(
          vscode.workspace.updateWorkspaceFolders(secondaryIndex, 1),
          true,
        );
        await waitFor(
          () =>
            !vscode.workspace.workspaceFolders?.some(
              (folder) => folder.name === "secondary",
            ),
          "Secondary workspace folder should be removed",
        );
        await waitFor(
          () => vscode.languages.getDiagnostics(diagnosticUri).length === 0,
          "Removed workspace diagnostics should be cleared",
        );
      } finally {
        if (
          !vscode.workspace.workspaceFolders?.some(
            (folder) => folder.name === "secondary",
          )
        ) {
          vscode.workspace.updateWorkspaceFolders(
            vscode.workspace.workspaceFolders?.length ?? 0,
            0,
            { uri: secondary.uri, name: secondary.name },
          );
        }
        await waitFor(
          () =>
            vscode.workspace.workspaceFolders?.some(
              (folder) => folder.name === "secondary",
            ) ?? false,
          "Secondary workspace folder should be restored",
        );
        try {
          await vscode.workspace.fs.delete(diagnosticUri);
        } catch {}
      }

      await waitFor(async () => {
        const locations = await definitionsInFile(
          "secondary",
          "src/component-nav.html",
          "conflict-card",
        );
        return (
          firstLocationPath(locations)?.endsWith(
            path.join("ui", "components", "conflict-card.html"),
          ) ?? false
        );
      }, "Re-added workspace folder should recreate its project state");
    });
  });

  suite("Diagnostics", () => {
    test("a build script's .ts helper shows hand-written-html-escaper and server-script-unescaped-markup, with the esc() quick fix", async () => {
      const helperUri = vscode.Uri.file(
        path.join(
          getWorkspaceFolder("primary").uri.fsPath,
          "src",
          "lib",
          "froth-list.ts",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(helperUri);
      const escaper = await waitForDiagnostic(
        doc.uri,
        (d) => d.code === "hand-written-html-escaper",
        "The helper's escapeHtml should be reported",
      );
      assert.strictEqual(escaper.severity, vscode.DiagnosticSeverity.Warning);
      assert.strictEqual(doc.getText(escaper.range), "escapeHtml");
      const markup = await waitForDiagnostic(
        doc.uri,
        (d) => d.code === "server-script-unescaped-markup",
        "The helper's plain template markup should be reported",
      );
      assert.strictEqual(doc.getText(markup.range), "${name}");
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        doc.uri,
        escaper.range,
      );
      assert.ok(
        actions.some(
          (a) =>
            a.title === "Make escapeHtml() call esc() from @bascik/bascik/html",
        ),
        `Expected the esc() quick fix, got: ${actions.map((a) => a.title).join(", ")}`,
      );
    });

    test("reports metadata annotation diagnostics from the unsaved component buffer", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "nested-project",
          "src",
          "components",
          "nested-widget.html",
        ),
      );
      const document = await vscode.workspace.openTextDocument(componentUri);
      const originalText = document.getText();
      const replacement = originalText.replace(
        "@prop heading - Main widget heading.",
        "@prop heading - Main widget heading.\n@prop heading - Duplicate.\n@slot missing - Missing slot.",
      );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        componentUri,
        new vscode.Range(
          document.positionAt(0),
          document.positionAt(originalText.length),
        ),
        replacement,
      );
      assert.ok(await vscode.workspace.applyEdit(edit));
      try {
        await waitFor(() => {
          const codes = vscode.languages
            .getDiagnostics(componentUri)
            .map((diagnostic) => diagnostic.code);
          return (
            codes.includes("component-metadata-duplicate-annotation") &&
            codes.includes("component-metadata-undeclared-annotation")
          );
        }, "Metadata annotation diagnostics should be published");

        const diagnostics = vscode.languages.getDiagnostics(componentUri);
        assert.ok(
          diagnostics
            .filter(
              (diagnostic) =>
                diagnostic.code === "component-metadata-duplicate-annotation" ||
                diagnostic.code === "component-metadata-undeclared-annotation",
            )
            .every(
              (diagnostic) =>
                diagnostic.severity === vscode.DiagnosticSeverity.Warning,
            ),
        );
      } finally {
        const restore = new vscode.WorkspaceEdit();
        restore.replace(
          componentUri,
          new vscode.Range(
            document.positionAt(0),
            document.positionAt(document.getText().length),
          ),
          originalText,
        );
        assert.ok(await vscode.workspace.applyEdit(restore));
      }
    });

    test("reports info when an ID reference is not declared in the component", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "src",
          "components",
          "id-reference-missing.html",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(componentUri);
      await waitFor(
        () =>
          vscode.languages
            .getDiagnostics(doc.uri)
            .some((diagnostic) =>
              diagnostic.message.includes(
                "is not declared in this component and will be left unscoped",
              ),
            ),
        "Missing ID reference diagnostics should be published",
      );
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const matches = diagnostics.filter((diagnostic) =>
        diagnostic.message.includes(
          "is not declared in this component and will be left unscoped",
        ),
      );
      assert.strictEqual(matches.length, 2);
      assert.ok(
        matches.every(
          (diagnostic) =>
            diagnostic.severity === vscode.DiagnosticSeverity.Information,
        ),
      );
    });

    test("checks ARIA and itemref ID lists and targets exact missing IDs", async () => {
      const componentUri = vscode.Uri.file(
        path.join(
          getWorkspaceFolder("primary").uri.fsPath,
          "src",
          "components",
          "id-reference-aria.html",
        ),
      );
      const document = await vscode.workspace.openTextDocument(componentUri);
      await waitFor(
        () =>
          vscode.languages
            .getDiagnostics(componentUri)
            .filter((diagnostic) =>
              diagnostic.message.includes("will be left unscoped"),
            ).length === 3,
        "All missing ARIA and itemref IDs should be diagnosed",
      );
      const diagnostics = vscode.languages
        .getDiagnostics(componentUri)
        .filter((diagnostic) =>
          diagnostic.message.includes("will be left unscoped"),
        );
      const targets = diagnostics.map((diagnostic) =>
        document.getText(diagnostic.range),
      );
      assert.deepStrictEqual(targets.sort(), [
        "missing-description",
        "missing-item",
        "missing-title",
      ]);
      assert.ok(
        diagnostics.every(
          (diagnostic) =>
            diagnostic.severity === vscode.DiagnosticSeverity.Information,
        ),
      );
    });

    test("does not report info when an ID reference resolves locally", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "src",
          "components",
          "id-reference-local.html",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(componentUri);
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      assert.ok(
        !diagnostics.some((diagnostic) =>
          diagnostic.message.includes(
            "is not declared in this component and will be left unscoped",
          ),
        ),
      );
    });

    test("does not report component ID reference info for non-component HTML", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<label for="missing">Email</label><a href="#outside">Outside</a>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      assert.ok(
        !diagnostics.some((diagnostic) =>
          diagnostic.message.includes(
            "is not declared in this component and will be left unscoped",
          ),
        ),
      );
    });

    test("ignores ID references inside component raw-text elements", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "src",
          "components",
          "id-reference-raw-text.html",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(componentUri);
      await waitForDiagnostic(
        doc.uri,
        (diagnostic) =>
          diagnostic.message.includes(
            "is not declared in this component and will be left unscoped",
          ),
        "Expected the undeclared ID reference outside the raw-text elements",
      );
      const diagnostics = vscode.languages
        .getDiagnostics(doc.uri)
        .filter((diagnostic) =>
          diagnostic.message.includes(
            "is not declared in this component and will be left unscoped",
          ),
        );
      assert.deepStrictEqual(
        diagnostics.map((diagnostic) => diagnostic.message),
        [
          'ID reference "outside" is not declared in this component and will be left unscoped.',
        ],
      );
    });

    test("warns when data-bascik-preserve contains an unknown token", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content: '<div data-bascik-preserve="id href"></div>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((diagnostic) =>
        diagnostic.message.includes(
          'Unknown data-bascik-preserve token "href"',
        ),
      );
      assert.ok(match, "Expected warning for an unknown preserve token");
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    test("accepts every valid preserve token", async () => {
      const document = await openWorkspaceDocument({
        language: "html",
        content: '<div data-bascik-preserve="class id name"></div>',
      });
      assert.ok(
        !vscode.languages
          .getDiagnostics(document.uri)
          .some((diagnostic) =>
            diagnostic.message.includes("Unknown data-bascik-preserve token"),
          ),
      );
    });

    test("does not warn for an external form outside a component file", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<form action="https://forms.example/submit"><input name="email"></form>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      assert.ok(
        !diagnostics.some((diagnostic) =>
          diagnostic.message.includes(
            'External form actions require data-bascik-preserve="name"',
          ),
        ),
      );
    });

    test("does not warn for a component external form when name ships as written (the default)", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const doc = await vscode.workspace.openTextDocument(
        vscode.Uri.file(
          path.join(
            workspaceFolder.uri.fsPath,
            "src",
            "components",
            "external-form.html",
          ),
        ),
      );
      // Nothing to wait for: give the server time to publish, then expect no warning.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.ok(
        !vscode.languages
          .getDiagnostics(doc.uri)
          .some((diagnostic) =>
            diagnostic.message.includes(
              'External form actions require data-bascik-preserve="name"',
            ),
          ),
      );
    });

    test("warns when a component external form does not preserve name attributes in a project that scopes name", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "nested-project",
          "src",
          "components",
          "external-form.html",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(componentUri);
      await waitFor(
        () =>
          vscode.languages
            .getDiagnostics(doc.uri)
            .some((diagnostic) =>
              diagnostic.message.includes(
                'External form actions require data-bascik-preserve="name"',
              ),
            ),
        "Expected warning for an external form with scoped names",
      );
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((diagnostic) =>
        diagnostic.message.includes(
          'External form actions require data-bascik-preserve="name"',
        ),
      );
      assert.ok(
        match,
        "Expected warning for an external form with scoped names",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    test("accepts an external form that preserves name attributes", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<form action="https://forms.example/submit" data-bascik-preserve="name"><input name="email"></form>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      assert.ok(
        !diagnostics.some((diagnostic) =>
          diagnostic.message.includes(
            'External form actions require data-bascik-preserve="name"',
          ),
        ),
      );
    });

    test("accepts an empty-valued preserve directive on an external form", async () => {
      const document = await openWorkspaceDocument({
        language: "html",
        content:
          '<form action="https://forms.example/submit" data-bascik-preserve=""><input name="email"></form>',
      });
      assert.ok(
        !vscode.languages
          .getDiagnostics(document.uri)
          .some((diagnostic) =>
            diagnostic.message.includes(
              'External form actions require data-bascik-preserve="name"',
            ),
          ),
      );
    });

    test("accepts a bare preserve directive on an external form", async () => {
      const document = await openWorkspaceDocument({
        language: "html",
        content:
          '<form action="https://forms.example/submit" data-bascik-preserve><input name="email"></form>',
      });
      assert.ok(
        !vscode.languages
          .getDiagnostics(document.uri)
          .some((diagnostic) =>
            diagnostic.message.includes(
              'External form actions require data-bascik-preserve="name"',
            ),
          ),
      );
    });

    test("warns on a radio group's name in a component a page uses twice, and clears when the page uses it once", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const component = await vscode.workspace.openTextDocument(
        vscode.Uri.file(
          path.join(
            workspaceFolder.uri.fsPath,
            "src",
            "components",
            "size-picker.html",
          ),
        ),
      );
      await vscode.window.showTextDocument(component);
      const warning = await waitForDiagnostic(
        component.uri,
        (diagnostic) => diagnostic.code === "shared-name-group",
        "Expected shared-name-group on size-picker.html",
      );
      assert.strictEqual(warning.severity, vscode.DiagnosticSeverity.Warning);
      assert.strictEqual(component.getText(warning.range), 'name="size"');
      assert.strictEqual(warning.range.start.line, 2);
      assert.match(
        warning.message,
        /used 2 times on src\/name-group-page\.html/,
      );
      assert.match(warning.message, /own <form>/);
      assert.match(warning.message, /data-bascik-attr-name="group"/);

      // Unsaved edits to the page count: with one usage left, the warning goes.
      const page = await vscode.workspace.openTextDocument(
        vscode.Uri.file(
          path.join(workspaceFolder.uri.fsPath, "src", "name-group-page.html"),
        ),
      );
      const original = page.getText();
      const secondLine = page.lineAt(1).rangeIncludingLineBreak;
      const remove = new vscode.WorkspaceEdit();
      remove.delete(page.uri, secondLine);
      assert.ok(await vscode.workspace.applyEdit(remove));
      try {
        await waitFor(
          () =>
            !vscode.languages
              .getDiagnostics(component.uri)
              .some((diagnostic) => diagnostic.code === "shared-name-group"),
          "Expected shared-name-group to clear when the page uses size-picker once",
        );
      } finally {
        const restore = new vscode.WorkspaceEdit();
        restore.replace(
          page.uri,
          new vscode.Range(
            page.positionAt(0),
            page.positionAt(page.getText().length),
          ),
          original,
        );
        await vscode.workspace.applyEdit(restore);
        await page.save();
      }
      await waitForDiagnostic(
        component.uri,
        (diagnostic) => diagnostic.code === "shared-name-group",
        "Expected shared-name-group again once the page uses size-picker twice",
      );
    });

    test("warns when no usage supplies the prop named by an attribute directive", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");
      const componentUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "src",
          "components",
          "attribute-card.html",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(componentUri);
      const match = await waitForDiagnostic(
        doc.uri,
        (diagnostic) =>
          diagnostic.message.includes(
            'data-bascik-attr-href references prop "link"',
          ),
        "Expected a hint for an attribute directive prop missing from every usage",
      );
      // A hint, not a warning: pages built from Markdown or a build script are invisible to the language server.
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Information);
      assert.strictEqual(match.code, "attr-prop-unsupplied");
    });

    test("reports error when script has both data-bascik-build and data-bascik-server", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          "<script data-bascik-build data-bascik-server>\nconsole.log(1);\n</script>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((d) =>
        d.message.includes(
          "data-bascik-build and data-bascik-server cannot both appear",
        ),
      );
      assert.ok(
        match,
        "Expected error diagnostic for conflicting script attributes",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    test("reports error when script has both data-bascik-routes and data-bascik-server", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          "<script data-bascik-routes data-bascik-server>\nconsole.log(1);\n</script>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((d) =>
        d.message.includes(
          "data-bascik-routes and data-bascik-server cannot both appear",
        ),
      );
      assert.ok(
        match,
        "Expected error diagnostic for conflicting routes/server script attributes",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    test("reports error when script has both data-bascik-routes and data-bascik-build", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          "<script data-bascik-routes data-bascik-build>\nconsole.log(1);\n</script>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((d) =>
        d.message.includes(
          "data-bascik-routes and data-bascik-build cannot both appear",
        ),
      );
      assert.ok(
        match,
        "Expected error diagnostic for conflicting routes/build script attributes",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    for (const directive of ["server", "routes"]) {
      test(`reports conflict when stream appears with ${directive}`, async () => {
        const document = await openWorkspaceDocument({
          language: "html",
          content: `<script data-bascik-stream data-bascik-${directive}>export default async () => "";</script>`,
        });
        const match = vscode.languages
          .getDiagnostics(document.uri)
          .find(
            (diagnostic) =>
              diagnostic.severity === vscode.DiagnosticSeverity.Error &&
              diagnostic.message.includes("cannot both appear"),
          );
        assert.ok(match);
      });
    }

    test("reports JS compatibility warning in html script tag", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        directory: "src/components",
        content: '<script>\nelement.id = "custom";\n</script>',
      });
      const match = await waitForDiagnostic(
        doc.uri,
        (d) => d.message.includes("Runtime .id assignment"),
        "Expected JS compatibility warning in script block",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    test("reports CSS compatibility warning in an inline style tag", async () => {
      const document = await openWorkspaceDocument({
        language: "html",
        directory: "src/components",
        content: "<style>\n[data-state] { color: red; }\n</style>",
      });
      await waitForDiagnostic(
        document.uri,
        (diagnostic) =>
          diagnostic.message.includes(
            "Standalone attribute selectors are not scoped",
          ),
        "Expected CSS compatibility warning in an inline style tag",
      );
    });

    test("does not report scoping rules in a page, which Bascik does not scope", async () => {
      const page = await openWorkspaceDocument({
        language: "html",
        content:
          '<style>\n[data-state] { color: red; }\n</style>\n<script>\nelement.id = "custom";\n</script>',
      });
      const css = await openWorkspaceDocument({
        language: "css",
        content: "[data-state] { color: red; }",
      });
      const js = await openWorkspaceDocument({
        language: "javascript",
        content: 'document.querySelector("[data-target]");',
      });
      for (const document of [page, css, js]) {
        assert.deepStrictEqual(
          vscode.languages
            .getDiagnostics(document.uri)
            .filter(
              (diagnostic) =>
                diagnostic.severity === vscode.DiagnosticSeverity.Error,
            ),
          [],
          `${document.uri.fsPath} is not a component file`,
        );
      }
    });

    test("does not report CSS compatibility warning for @import in html style tag", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        directory: "src/components",
        content: '<style>\n@import "theme.css";\n</style>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((d) =>
        d.message.includes("CSS @import is not processed"),
      );
      assert.ok(
        !match,
        "Should NOT report CSS compatibility warning for @import in style block",
      );
    });

    test("reports unclosed component tag warning", async () => {
      const doc = await vscode.workspace.openTextDocument(
        vscode.Uri.file(
          path.join(
            getWorkspaceFolder("primary").uri.fsPath,
            "src",
            "unclosed-component.html",
          ),
        ),
      );
      const match = await waitForDiagnostic(
        doc.uri,
        (d) => d.message.includes("Component tag <my-button> is unclosed"),
        "Expected unclosed component tag warning",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    test("does not report unclosed component warning when nested component is self-closing", async () => {
      const doc = await vscode.workspace.openTextDocument(
        vscode.Uri.file(
          path.join(
            getWorkspaceFolder("primary").uri.fsPath,
            "src",
            "self-closing-component.html",
          ),
        ),
      );
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((d) =>
        d.message.includes("Component tag <my-card> is unclosed"),
      );
      assert.ok(
        !match,
        "Should NOT report unclosed warning when nested child component is self-closing",
      );
    });

    test("does not report warning for multiple style tags", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          "<style>.a { color: red; }</style>\n<style>.b { color: blue; }</style>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find((d) =>
        d.message.includes("Component has multiple <style> tags"),
      );
      assert.ok(!match, "Should not report warning for multiple style tags");
    });

    test("reports companion CSS file conflict when opening html file", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");

      const companionUri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "src",
          "components",
          "companion.html",
        ),
      );
      const doc = await vscode.workspace.openTextDocument(companionUri);
      const match = await waitForDiagnostic(
        doc.uri,
        (d) =>
          d.message.includes(
            "Component has both a companion .css file and an inline <style> tag",
          ),
        "Expected warning for companion CSS file conflict",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    test("does not report compatibility warnings in test or spec files", async () => {
      const folder = getWorkspaceFolder("primary");
      const testFileUri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "example.test.ts"),
      );
      await vscode.workspace.fs.writeFile(
        testFileUri,
        Buffer.from(
          'document.querySelector("[data-target]");\nelement.id = "custom";',
        ),
      );
      try {
        const doc = await vscode.workspace.openTextDocument(testFileUri);
        await new Promise((resolve) => setTimeout(resolve, 100));
        const diagnostics = vscode.languages.getDiagnostics(doc.uri);
        assert.strictEqual(
          diagnostics.length,
          0,
          "Test and spec files should receive no Bascik scoping diagnostics",
        );
      } finally {
        try {
          await vscode.workspace.fs.delete(testFileUri);
        } catch {}
      }
    });

    test("reports compatibility warning in a component companion CSS file", async () => {
      const doc = await openWorkspaceDocument({
        language: "css",
        directory: "src/components",
        content: "[data-state] { color: red; }",
      });
      const match = await waitForDiagnostic(
        doc.uri,
        (d) =>
          d.message.includes("Standalone attribute selectors are not scoped"),
        "Expected CSS warning in a companion CSS file",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    // The "plain" folder has no bascik.config and no package.json listing @bascik/bascik: a React or Vue app with its
    // own src/components and src/api must not get Bascik's scoping or API route rules.
    test("reports nothing in a workspace folder that is not a Bascik project", async () => {
      const plain = getWorkspaceFolder("plain");
      const plainSource = vscode.Uri.file(path.join(plain.uri.fsPath, "src"));
      const files: [string, string][] = [
        ["src/components/menu-button.css", "[data-state] { color: red; }"],
        [
          "src/components/menu-button.ts",
          'document.querySelector("[data-target]");',
        ],
        ["src/api/users.ts", "export default function handler() {}"],
      ];
      try {
        const documents: vscode.TextDocument[] = [];
        for (const [relative, content] of files) {
          const uri = vscode.Uri.file(path.join(plain.uri.fsPath, relative));
          await vscode.workspace.fs.writeFile(uri, Buffer.from(content));
          documents.push(await vscode.workspace.openTextDocument(uri));
        }
        // The same CSS in the Bascik folder is flagged, so the server has answered by the time it is.
        const control = await openWorkspaceDocument({
          language: "css",
          directory: "src/components",
          content: "[data-state] { color: red; }",
        });
        await waitForDiagnostic(
          control.uri,
          (d) =>
            d.message.includes("Standalone attribute selectors are not scoped"),
          "Expected the Bascik folder's CSS to be flagged",
        );
        for (const document of documents) {
          const diagnostics = vscode.languages
            .getDiagnostics(document.uri)
            .filter((d) => d.source === "bascik");
          assert.deepStrictEqual(
            diagnostics.map((d) => d.message),
            [],
            `${path.basename(document.uri.fsPath)} is not in a Bascik project`,
          );
        }
      } finally {
        try {
          await vscode.workspace.fs.delete(plainSource, { recursive: true });
        } catch {}
      }
    });

    test("reports compatibility warning in a component companion JS file", async () => {
      const doc = await openWorkspaceDocument({
        language: "javascript",
        directory: "src/components",
        content: 'document.querySelector("[data-target]");',
      });
      const match = await waitForDiagnostic(
        doc.uri,
        (d) => d.message.includes("Attribute selectors are not rewritten"),
        "Expected JS warning in a companion JS file",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    test("reports compatibility warning in a component companion TypeScript file", async () => {
      const document = await openWorkspaceDocument({
        language: "typescript",
        directory: "src/components",
        content: 'document.querySelectorAll("[data-target]");',
      });
      await waitForDiagnostic(
        document.uri,
        (diagnostic) =>
          diagnostic.message.includes("Attribute selectors are not rewritten"),
        "Expected JS warning in a companion TypeScript file",
      );
    });

    test("reports template classList replacement error in a component companion TypeScript file", async () => {
      const document = await openWorkspaceDocument({
        language: "typescript",
        directory: "src/components",
        content: 'element.classList.replace("old", `state-${nextState}`);',
      });
      const match = await waitForDiagnostic(
        document.uri,
        (diagnostic) =>
          diagnostic.message.includes(
            "Template-literal class names are not rewritten safely",
          ),
        "Expected template classList replacement diagnostic",
      );
      // Every compatibility rule is an error (docs/content/compatibility.md).
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    test("does not warn for a hyphenated component filename", async () => {
      const uri = vscode.Uri.file(
        path.join(
          getWorkspaceFolder("primary").uri.fsPath,
          "src",
          "components",
          "my-button.html",
        ),
      );
      await vscode.workspace.openTextDocument(uri);
      assert.ok(
        !vscode.languages
          .getDiagnostics(uri)
          .some((diagnostic) =>
            diagnostic.message.includes(
              "custom elements should include a hyphen",
            ),
          ),
      );
    });

    test("does not report properly nested matching component tags as unclosed", async () => {
      const document = await openWorkspaceDocument({
        language: "html",
        content:
          "<my-card><my-card></my-card><my-button></my-button></my-card>",
      });
      assert.ok(
        !vscode.languages
          .getDiagnostics(document.uri)
          .some((diagnostic) => diagnostic.message.includes("is unclosed")),
      );
    });

    test("reports non-hyphenated component name warning for component files in src/components/", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");

      const nonHyphenatedUri = vscode.Uri.file(
        path.join(workspaceFolder.uri.fsPath, "src", "components", "card.html"),
      );
      // Test file with fsPath ending with src/components/card.html
      const fileDoc = await vscode.workspace.openTextDocument(nonHyphenatedUri);
      const match = await waitForDiagnostic(
        fileDoc.uri,
        (d) =>
          d.message.includes(
            "Under WHATWG HTML §4.13, custom elements should include a hyphen",
          ),
        "Expected non-hyphenated component warning",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    test("reports non-hyphenated component name warning for files in a second configured components root", async () => {
      const workspaceFolder = getWorkspaceFolder("primary");

      const uri = vscode.Uri.file(
        path.join(
          workspaceFolder.uri.fsPath,
          "shared-components",
          "widget.html",
        ),
      );
      const fileDoc = await vscode.workspace.openTextDocument(uri);
      const match = await waitForDiagnostic(
        fileDoc.uri,
        (d) =>
          d.message.includes(
            "Under WHATWG HTML §4.13, custom elements should include a hyphen",
          ),
        "Expected non-hyphenated component warning for a file in the second root",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    test("reports server script missing default export error", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content: "<script data-bascik-server>\nconst x = 1;\n</script>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find(
        (d) => d.code === "server-script-missing-default-export",
      );
      assert.ok(
        match,
        "Expected server-script-missing-default-export diagnostic",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
      assert.ok(
        match.message.includes(
          "A data-bascik-server script must `export default` a function `(request, context, { signal })`.",
        ),
        `Expected server script message, got: ${match.message}`,
      );
    });

    test("reports build script missing default export error", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content: "<script data-bascik-build>\nconsole.log(1);\n</script>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find(
        (d) => d.code === "server-script-missing-default-export",
      );
      assert.ok(
        match,
        "Expected server-script-missing-default-export diagnostic for build script",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
      assert.ok(
        match.message.includes(
          "A data-bascik-build script must `export default` a function returning a string. Expected: export default async function() { ... }",
        ),
        `Expected build script message, got: ${match.message}`,
      );
    });

    test("reports routes script missing default export error", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content: "<script data-bascik-routes>\nconsole.log(1);\n</script>",
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find(
        (d) => d.code === "server-script-missing-default-export",
      );
      assert.ok(
        match,
        "Expected server-script-missing-default-export diagnostic for routes script",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
      assert.ok(
        match.message.includes(
          "A data-bascik-routes script must `export default` a function returning an array. Expected: export default async function() { ... }",
        ),
        `Expected routes script message, got: ${match.message}`,
      );
    });

    test("accepts clean build script with default export and console.log without diagnostics", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<script data-bascik-build>\nconsole.log("building");\nexport default async function () {\n  return "<div>build</div>";\n}\n</script>',
      });
      const diagnostics = vscode.languages
        .getDiagnostics(doc.uri)
        .filter((d) => d.source === "bascik");
      assert.strictEqual(
        diagnostics.length,
        0,
        `Expected 0 diagnostics for clean build script, got: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
      );
    });

    test("does not report missing default export on build script with external src", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<script data-bascik-build src="@/lib/nav-helper.ts"></script>',
      });
      const diagnostics = vscode.languages
        .getDiagnostics(doc.uri)
        .filter((d) => d.code === "server-script-missing-default-export");
      assert.strictEqual(diagnostics.length, 0);
    });

    test("reports stream script href sink warning", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          // A markup template reports the hole as server-script-unescaped-markup instead; a bare attribute
          // string still gets the URL sink warning.
          '<script data-bascik-stream>\nexport default async (request) => {\n  return `href="${x}"`;\n};\n</script>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find(
        (d) => d.code === "server-script-sink-url-attribute",
      );
      assert.ok(match, "Expected server-script-sink-url-attribute warning");
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Warning);
    });

    for (const [code, template] of [
      ["server-script-sink-event-handler", '<button onclick="${request}">'],
      ["server-script-sink-unquoted-attribute", "<div title=${request}>"],
      ["server-script-sink-inline-script", "<script>${request}</script>"],
      ["server-script-sink-style", "<style>.x { color: ${request}; }</style>"],
      // A request value in markup text is covered by server-script-unescaped-markup.
      ["server-script-unescaped-markup", "<p>${request.url}</p>"],
    ] as const) {
      test(`publishes ${code} through HTML integration`, async () => {
        const document = await openWorkspaceDocument({
          language: "html",
          content: `<script data-bascik-server>export default async (request) => \`${template}\`;</script>`,
        });
        assert.ok(
          vscode.languages
            .getDiagnostics(document.uri)
            .some((diagnostic) => diagnostic.code === code),
        );
      });
    }

    for (const extension of ["js", "ts"]) {
      test(`publishes API route diagnostics for ${extension.toUpperCase()}`, async () => {
        const folder = getWorkspaceFolder("primary");
        const uri = vscode.Uri.file(
          path.join(folder.uri.fsPath, "src", "api", `diagnostic.${extension}`),
        );
        await vscode.workspace.fs.createDirectory(
          vscode.Uri.file(path.dirname(uri.fsPath)),
        );
        await vscode.workspace.fs.writeFile(
          uri,
          Buffer.from(
            extension === "ts"
              ? "export const POST = async (request: Request) => { const body = await request.json(); return Response.json(body); };"
              : "export const POST = async (request) => { const body = await request.json(); return Response.json(body); };",
          ),
        );
        try {
          await vscode.workspace.openTextDocument(uri);
          await waitFor(
            () =>
              vscode.languages
                .getDiagnostics(uri)
                .some((diagnostic) => diagnostic.message.includes("try/catch")),
            "API route diagnostic should be published",
          );
          const match = vscode.languages
            .getDiagnostics(uri)
            .find((diagnostic) => diagnostic.message.includes("try/catch"));
          assert.strictEqual(
            match?.severity,
            vscode.DiagnosticSeverity.Information,
          );
        } finally {
          try {
            await vscode.workspace.fs.delete(uri);
          } catch {}
        }
      });
    }

    test("publishes API route error and warning severities", async () => {
      const folder = getWorkspaceFolder("primary");
      const uri = vscode.Uri.file(
        path.join(folder.uri.fsPath, "src", "api", "invalid-method.ts"),
      );
      await vscode.workspace.fs.createDirectory(
        vscode.Uri.file(path.dirname(uri.fsPath)),
      );
      await vscode.workspace.fs.writeFile(
        uri,
        Buffer.from(
          "export const post = async (): Promise<Response> => new Response();",
        ),
      );
      try {
        await vscode.workspace.openTextDocument(uri);
        await waitFor(
          () => vscode.languages.getDiagnostics(uri).length >= 2,
          "API route error and warning diagnostics should be published",
        );
        const diagnostics = vscode.languages.getDiagnostics(uri);
        assert.ok(
          diagnostics.some(
            (diagnostic) =>
              diagnostic.severity === vscode.DiagnosticSeverity.Warning &&
              diagnostic.message.includes("must be uppercase"),
          ),
        );
        assert.ok(
          diagnostics.some(
            (diagnostic) =>
              diagnostic.severity === vscode.DiagnosticSeverity.Error &&
              diagnostic.message.includes(
                "does not export any recognized HTTP method handler",
              ),
          ),
        );
      } finally {
        try {
          await vscode.workspace.fs.delete(uri);
        } catch {}
      }
    });

    test("reports conflict error when script has both data-bascik-stream and data-bascik-build", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<script data-bascik-stream data-bascik-build>\nexport default async () => "";\n</script>',
      });
      const diagnostics = vscode.languages.getDiagnostics(doc.uri);
      const match = diagnostics.find(
        (d) =>
          d.message.includes(
            "data-bascik-build and data-bascik-stream cannot both appear",
          ) ||
          d.message.includes(
            "data-bascik-stream and data-bascik-build cannot both appear",
          ),
      );
      assert.ok(
        match,
        "Expected error diagnostic for conflicting stream and build directives",
      );
      assert.strictEqual(match.severity, vscode.DiagnosticSeverity.Error);
    });

    test("clean server script yields zero bascik diagnostics in that block", async () => {
      const doc = await openWorkspaceDocument({
        language: "html",
        content:
          '<script data-bascik-server>\nimport { html } from "@bascik/bascik/html";\nexport default async (request, context, { signal }) => {\n  const user = request.headers.get("x-user") ?? "guest";\n  return html`<p>Hello ${user}</p>`;\n};\n</script>',
      });
      const diagnostics = vscode.languages
        .getDiagnostics(doc.uri)
        .filter((d) => d.source === "bascik");
      assert.strictEqual(diagnostics.length, 0);
    });
  });

  // Highlighting comes from a TextMate grammar injected into the `html` language, whose root grammar is
  // `text.html.derivative`, not `text.html.basic`. VS Code has no public token API; `_workbench.captureSyntaxTokens`
  // is the command its own colorization tests use. Each token is `{ c: text, t: space-separated scopes }`.
  suite("Bascik attribute highlighting", () => {
    interface CapturedToken {
      c: string;
      t: string;
    }

    async function tokensOf(content: string): Promise<CapturedToken[]> {
      const document = await openWorkspaceDocument({
        language: "html",
        content,
        directory: "src/components",
      });
      return vscode.commands.executeCommand<CapturedToken[]>(
        "_workbench.captureSyntaxTokens",
        document.uri,
      );
    }

    function scopesOf(tokens: CapturedToken[], text: string): string[] {
      const token = tokens.find((candidate) => candidate.c === text);
      assert.ok(
        token,
        `Expected a token "${text}" in ${JSON.stringify(tokens.map((t) => t.c))}`,
      );
      return token.t.split(" ");
    }

    test("scopes Bascik attribute names in an .html document and keeps their values", async () => {
      const tokens = await tokensOf(
        '<user-card data-bascik-prop-role="Admin" data-bascik-slot>\n<script data-bascik-build>export default () => 1;</script>\n</user-card>\n',
      );
      for (const name of [
        "data-bascik-prop-role",
        "data-bascik-slot",
        "data-bascik-build",
      ]) {
        assert.ok(
          scopesOf(tokens, name).includes("entity.other.attribute-name.bascik"),
          `${name} should be scoped as a Bascik attribute name`,
        );
      }
      const valueScopes = scopesOf(tokens, "Admin");
      assert.ok(
        valueScopes.includes("string.quoted.double.html"),
        `The attribute value should stay an HTML string, got ${valueScopes.join(" ")}`,
      );
      assert.ok(
        tokens.every((token) => !token.t.includes("invalid.illegal")),
        `No token should be marked illegal: ${JSON.stringify(tokens)}`,
      );
    });

    test("leaves Bascik names in text, comments and unknown attributes alone", async () => {
      const tokens = await tokensOf(
        "<p data-bascik-slotted>data-bascik-slot</p>\n<!-- data-bascik-build -->\n",
      );
      assert.ok(tokens.length > 0, "The document should be tokenized");
      assert.ok(
        tokens.every(
          (token) => !token.t.includes("entity.other.attribute-name.bascik"),
        ),
        `Nothing here is a Bascik attribute: ${JSON.stringify(tokens)}`,
      );
    });

    // The injection embeds VS Code's own TypeScript grammar and maps it to the `typescript` language, so the
    // editor's language-aware commands (comment toggling, brackets, snippets) act as TypeScript in the block.
    const TYPESCRIPT_PAGE = [
      "<script",
      "  data-bascik-build",
      '  type="text/typescript"',
      ">",
      '  import { seo } from "@/lib/seo.ts";',
      "  const count: number = 1;",
      "</script>",
      "<p>Milk frother</p>",
      "<script>",
      "  const total = 2;",
      "</script>",
      '<script type="text/typscript">',
      "  const typo = 3;",
      "</script>",
      "",
    ].join("\n");

    test("colors a type=text/typescript block with VS Code's TypeScript grammar and keeps the tag's Bascik colors", async () => {
      const tokens = await tokensOf(TYPESCRIPT_PAGE);
      const annotation = scopesOf(tokens, "number");
      assert.ok(
        annotation.includes("source.ts") &&
          annotation.includes("support.type.primitive.ts"),
        `number should be a TypeScript type, got ${annotation.join(" ")}`,
      );
      assert.ok(
        scopesOf(tokens, "import").includes("keyword.control.import.ts"),
        "import should be a TypeScript keyword",
      );
      assert.ok(
        scopesOf(tokens, "data-bascik-build").includes(
          "entity.other.attribute-name.bascik",
        ),
        "The Bascik attribute on the TypeScript script tag keeps its color",
      );
      assert.ok(
        !scopesOf(tokens, "Milk frother").some((scope) =>
          scope.startsWith("source."),
        ),
        "The document goes back to HTML after the block",
      );
      assert.ok(
        scopesOf(tokens, "total").includes("source.js"),
        "A plain script stays JavaScript",
      );
      const typo = tokens.find((token) => token.c.includes("typo"));
      assert.ok(typo, "The misspelled block should be tokenized");
      assert.ok(
        !typo.t.split(" ").includes("source.ts"),
        "A misspelled type is left to VS Code's HTML grammar",
      );
    });

    test("toggles a // comment inside a type=text/typescript block and <!-- --> outside it", async () => {
      const document = await openWorkspaceDocument({
        language: "html",
        content: TYPESCRIPT_PAGE,
        directory: "src/components",
      });
      const editor = await vscode.window.showTextDocument(document, {
        preview: false,
      });
      try {
        // Make sure the embedded grammar has loaded before asking for the language at a position.
        await vscode.commands.executeCommand(
          "_workbench.captureSyntaxTokens",
          document.uri,
        );
        // The command goes to the editor VS Code takes for the focused one. In a window that is not in front, the chat
        // side bar's input box stays "focused" after this editor takes over, and gets the command instead. The
        // fixture workspace's settings keep that side bar closed.
        // The editor tokenizes the model in the background and loads an embedded language's configuration when
        // it first meets the language, so a toggle right after opening can find nothing to apply. Retry until the
        // line changes; a wrong comment style still fails.
        const toggleAt = async (lineNumber: number): Promise<string> => {
          const before = document.lineAt(lineNumber).text;
          for (let attempt = 0; attempt < 40; attempt++) {
            editor.selection = new vscode.Selection(
              lineNumber,
              4,
              lineNumber,
              4,
            );
            await vscode.commands.executeCommand("editor.action.commentLine");
            if (document.lineAt(lineNumber).text !== before) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return document.lineAt(lineNumber).text;
        };
        assert.strictEqual(
          await toggleAt(5),
          "  // const count: number = 1;",
          "A TypeScript line gets a TypeScript line comment",
        );
        assert.strictEqual(
          await toggleAt(7),
          "<!-- <p>Milk frother</p> -->",
          "An HTML line outside the block keeps HTML comments",
        );
        assert.strictEqual(
          await toggleAt(12),
          "  <!-- const typo = 3; -->",
          "A misspelled type is not TypeScript",
        );
      } finally {
        await vscode.commands.executeCommand(
          "workbench.action.revertAndCloseActiveEditor",
        );
      }
    });
  });

  // VS Code's built-in HTML server joins every <script> without type="module" into one JavaScript file, so two
  // Bascik scripts that each `export default` show "A module cannot have multiple default exports". The extension
  // never changes the setting on its own: in a Bascik workspace it asks once, and only a click writes the
  // workspace folder settings. The "plain" folder has no Bascik config and must be left exactly as VS Code has it.
  suite("Built-in HTML script check prompt", () => {
    const TWO_DEFAULT_EXPORTS = [
      "<p>Hi</p>",
      "<script data-bascik-server>",
      "  export default () => 'a';",
      "</script>",
      "<script data-bascik-build>",
      "  export default () => 'b';",
      "</script>",
    ].join("\n");
    const createdPaths: vscode.Uri[] = [];
    let api: BascikExtensionApi;

    function isMultipleDefaultExports(diagnostic: vscode.Diagnostic): boolean {
      return diagnostic.message.includes("multiple default exports");
    }

    async function exists(uri: vscode.Uri): Promise<boolean> {
      try {
        await vscode.workspace.fs.stat(uri);
        return true;
      } catch {
        return false;
      }
    }

    function folderSetting(name: string) {
      return vscode.workspace
        .getConfiguration("html", getWorkspaceFolder(name))
        .inspect<boolean>("validate.scripts");
    }

    /** Writes a page with two default-exporting scripts in `folderName` and shows it, as the HTML server needs. */
    async function showTwoExportPage(
      folderName: string,
    ): Promise<vscode.TextDocument> {
      const folder = getWorkspaceFolder(folderName);
      const uri = vscode.Uri.file(
        path.join(
          folder.uri.fsPath,
          `tmp-script-check-${createdPaths.length}.html`,
        ),
      );
      await vscode.workspace.fs.writeFile(
        uri,
        Buffer.from(TWO_DEFAULT_EXPORTS),
      );
      createdPaths.push(uri);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: false });
      return doc;
    }

    /** Polls for up to 15 seconds; the HTML server debounces and starts lazily. */
    async function eventually(
      predicate: () => boolean | Promise<boolean>,
      message: () => string,
    ): Promise<void> {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (await predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.fail(message());
    }

    function diagnosticSummary(uri: vscode.Uri): string {
      return JSON.stringify(
        vscode.languages
          .getDiagnostics(uri)
          .map((diagnostic) => [diagnostic.source, diagnostic.message]),
      );
    }

    suiteSetup(async () => {
      const ext = getBascikExtension();
      assert.ok(ext);
      api = (
        ext.isActive ? ext.exports : await ext.activate()
      ) as BascikExtensionApi;
      await api.firstScriptCheck;
      for (const name of ["primary", "secondary"]) {
        const dir = vscode.Uri.joinPath(
          getWorkspaceFolder(name).uri,
          ".vscode",
        );
        assert.ok(
          !(await exists(dir)),
          `${dir.fsPath} should not exist before this suite; a previous run may have left it behind`,
        );
        createdPaths.push(dir);
      }
    });

    suiteTeardown(async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      for (const name of ["primary", "secondary"]) {
        await vscode.workspace
          .getConfiguration("html", getWorkspaceFolder(name))
          .update(
            "validate.scripts",
            undefined,
            vscode.ConfigurationTarget.WorkspaceFolder,
          );
      }
      for (const uri of createdPaths) {
        try {
          await vscode.workspace.fs.delete(uri, { recursive: true });
        } catch {}
      }
      // Under --extensionTestsPath workspaceState lives in memory for this run only; clearing it keeps a dismissal
      // from one test out of the next.
      await api?.scriptCheck.clearDismissal();
    });

    test("activation in the Bascik workspace shows one prompt for the Bascik folders only", async () => {
      assert.strictEqual(
        api.scriptCheck.prompts.length,
        1,
        'Expected exactly one prompt at activation. If there is none, a stored "Don\'t ask again" from an earlier run may hide it.',
      );
      const [prompt] = api.scriptCheck.prompts;
      assert.deepStrictEqual([...prompt.folders].sort(), [
        "primary",
        "secondary",
      ]);
      assert.deepStrictEqual(prompt.buttons, [
        "Add to workspace settings",
        "Don't ask again",
      ]);
      assert.match(
        prompt.message,
        /A module cannot have multiple default exports/,
      );
      assert.match(prompt.message, /Bascik runs each script on its own/);
      const first = await api.firstScriptCheck;
      assert.strictEqual(first.outcome, "prompted");
      assert.strictEqual(first.folders.plain, "not-bascik");
      // At most once per session: checking again shows nothing new.
      assert.strictEqual(
        (await api.scriptCheck.check()).outcome,
        "asked-this-session",
      );
      assert.strictEqual(api.scriptCheck.prompts.length, 1);
    });

    test("a non-Bascik folder gets no prompt and keeps VS Code's script check", async () => {
      const setting = folderSetting("plain");
      assert.strictEqual(setting?.workspaceFolderValue, undefined);
      assert.strictEqual(setting?.workspaceValue, undefined);
      assert.strictEqual(
        vscode.workspace
          .getConfiguration("html", getWorkspaceFolder("plain"))
          .get("validate.scripts"),
        true,
      );
      assert.ok(
        !api.scriptCheck.prompts.some((prompt) =>
          prompt.folders.includes("plain"),
        ),
      );
      const doc = await showTwoExportPage("plain");
      await eventually(
        () =>
          vscode.languages
            .getDiagnostics(doc.uri)
            .some(isMultipleDefaultExports),
        () =>
          `VS Code should still check scripts outside Bascik projects: ${diagnosticSummary(doc.uri)}`,
      );
    });

    test("Add to workspace settings writes the folder settings, keeps other settings, and clears the false error", async () => {
      const doc = await showTwoExportPage("primary");
      await eventually(
        () =>
          vscode.languages
            .getDiagnostics(doc.uri)
            .some(isMultipleDefaultExports),
        () =>
          `Before the click, VS Code reports the false error in a Bascik page: ${diagnosticSummary(doc.uri)}`,
      );
      // An existing settings file is merged, never replaced.
      const secondarySettings = vscode.Uri.joinPath(
        getWorkspaceFolder("secondary").uri,
        ".vscode",
        "settings.json",
      );
      await vscode.workspace.fs.writeFile(
        secondarySettings,
        Buffer.from('{\n  "editor.tabSize": 3\n}\n'),
      );
      await eventually(
        () =>
          vscode.workspace
            .getConfiguration("editor", getWorkspaceFolder("secondary"))
            .inspect("tabSize")?.workspaceFolderValue === 3,
        () => "VS Code should read the existing secondary settings",
      );
      const userValueBefore = folderSetting("primary")?.globalValue;

      const [prompt] = api.scriptCheck.prompts;
      prompt.answer("Add to workspace settings");
      await prompt.done;

      for (const name of ["primary", "secondary"]) {
        const settingsUri = vscode.Uri.joinPath(
          getWorkspaceFolder(name).uri,
          ".vscode",
          "settings.json",
        );
        const text = Buffer.from(
          await vscode.workspace.fs.readFile(settingsUri),
        ).toString("utf8");
        assert.match(
          text,
          /"html\.validate\.scripts":\s*false/,
          `${name}: ${text}`,
        );
        assert.strictEqual(folderSetting(name)?.workspaceFolderValue, false);
      }
      const secondaryText = Buffer.from(
        await vscode.workspace.fs.readFile(secondarySettings),
      ).toString("utf8");
      assert.match(secondaryText, /"editor\.tabSize":\s*3/);
      assert.strictEqual(
        folderSetting("primary")?.globalValue,
        userValueBefore,
      );
      assert.strictEqual(
        folderSetting("plain")?.workspaceFolderValue,
        undefined,
      );

      await eventually(
        () =>
          !vscode.languages
            .getDiagnostics(doc.uri)
            .some(isMultipleDefaultExports),
        () =>
          `After the click, the false error should go away: ${diagnosticSummary(doc.uri)}`,
      );
    });

    test("a folder that sets the value true or false is never asked", async () => {
      for (const value of [false, true]) {
        for (const name of ["primary", "secondary"]) {
          await vscode.workspace
            .getConfiguration("html", getWorkspaceFolder(name))
            .update(
              "validate.scripts",
              value,
              vscode.ConfigurationTarget.WorkspaceFolder,
            );
        }
        api.scriptCheck.forgetSession();
        const result = await api.scriptCheck.check();
        assert.strictEqual(result.outcome, "nothing-to-ask", `value ${value}`);
        assert.strictEqual(result.folders.primary, "already-set");
        assert.strictEqual(result.folders.secondary, "already-set");
        assert.strictEqual(api.scriptCheck.prompts.length, 1);
      }
    });

    test("Don't ask again is stored for the workspace and outlasts the session", async () => {
      for (const name of ["primary", "secondary"]) {
        await vscode.workspace
          .getConfiguration("html", getWorkspaceFolder(name))
          .update(
            "validate.scripts",
            undefined,
            vscode.ConfigurationTarget.WorkspaceFolder,
          );
      }
      api.scriptCheck.forgetSession();
      assert.strictEqual((await api.scriptCheck.check()).outcome, "prompted");
      const prompt = api.scriptCheck.prompts.at(-1)!;
      prompt.answer("Don't ask again");
      await prompt.done;
      assert.strictEqual(api.scriptCheck.isDismissed(), true);

      // A new session reads workspaceState, not memory, so it stays quiet.
      api.scriptCheck.forgetSession();
      assert.strictEqual((await api.scriptCheck.check()).outcome, "dismissed");
      assert.strictEqual(api.scriptCheck.prompts.length, 2);
      // Dismissing writes no setting anywhere.
      assert.strictEqual(
        folderSetting("primary")?.workspaceFolderValue,
        undefined,
      );
      assert.strictEqual(folderSetting("primary")?.globalValue, undefined);
    });
  });
});
