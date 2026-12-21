import { describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { StaleDiagnosticsFilter } from "./stale-diagnostics";

const page = "file:///site/src/pages/index.html";
const uri = { toString: () => page } as unknown as vscode.Uri;
const errors = [] as vscode.Diagnostic[];

const publish = (version?: number, target = page) => ({
  jsonrpc: "2.0",
  method: "textDocument/publishDiagnostics",
  params: { uri: target, version, diagnostics: [] },
});

/** A filter over one open page whose version the test sets, and what reaches the client. */
function setup(open: Record<string, number> = { [page]: 4 }) {
  const versions = { ...open };
  const filter = new StaleDiagnosticsFilter((target) => versions[target]);
  const received = vi.fn();
  const shown = vi.fn();
  return {
    versions,
    arrive: (message: object) =>
      filter.messageStrategy.handleMessage(message as never, received),
    show: () => filter.handleDiagnostics(uri, errors, shown),
    received,
    shown,
  };
}

describe("StaleDiagnosticsFilter", () => {
  it("drops a publish computed for a text older than the open document", () => {
    // The editor applied an edit (version 5) before the server received it; the server's check of version 4 lands.
    const { versions, arrive, received } = setup();
    versions[page] = 5;
    arrive(publish(4));
    expect(received).not.toHaveBeenCalled();
  });

  it("keeps a publish for the open document's version, and a newer one", () => {
    const { arrive, received } = setup();
    arrive(publish(4));
    arrive(publish(6));
    expect(received).toHaveBeenCalledTimes(2);
  });

  it("drops a kept publish if the document changed while the client converted it", () => {
    const { versions, arrive, show, received, shown } = setup();
    arrive(publish(4));
    expect(received).toHaveBeenCalledOnce();
    versions[page] = 5;
    show();
    expect(shown).not.toHaveBeenCalled();
  });

  it("shows a kept publish while the document is unchanged", () => {
    const { arrive, show, shown } = setup();
    arrive(publish(4));
    show();
    expect(shown).toHaveBeenCalledWith(uri, errors);
  });

  it("keeps a publish without a version, such as the clear sent when a document closes", () => {
    const { versions, arrive, show, received, shown } = setup();
    arrive(publish(3));
    versions[page] = 9;
    arrive(publish(undefined));
    show();
    expect(received).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenCalledOnce();
  });

  it("keeps a publish for a document that is not open", () => {
    const { arrive, show, received, shown } = setup({});
    arrive(publish(2));
    show();
    expect(received).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenCalledOnce();
  });

  it("passes every other message through untouched", () => {
    const { versions, arrive, received } = setup();
    versions[page] = 5;
    const others = [
      {
        jsonrpc: "2.0",
        method: "window/logMessage",
        params: { uri: page, version: 1 },
      },
      {
        jsonrpc: "2.0",
        id: 7,
        method: "textDocument/publishDiagnostics",
        params: { uri: page, version: 1 },
      },
      { jsonrpc: "2.0", id: 8, result: null },
      {
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: null,
      },
    ];
    for (const message of others) arrive(message);
    expect(received).toHaveBeenCalledTimes(others.length);
  });

  it("judges each document by its own version", () => {
    const other = "file:///site/src/pages/about.html";
    const { arrive, received } = setup({ [page]: 5, [other]: 2 });
    arrive(publish(4));
    arrive(publish(2, other));
    expect(received).toHaveBeenCalledOnce();
    expect(received.mock.calls[0][0].params.uri).toBe(other);
  });
});
