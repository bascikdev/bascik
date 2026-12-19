import type {
  HandleDiagnosticsSignature,
  Message,
  MessageStrategy,
} from "vscode-languageclient/node";
import type * as vscode from "vscode";

const PUBLISH_DIAGNOSTICS = "textDocument/publishDiagnostics";

interface PublishParams {
  uri: string;
  version?: number;
}

/**
 * Keeps diagnostics computed against an older text out of the editor.
 *
 * The server checks the text it last received. An edit can reach the editor before the server receives it, so a
 * publish for the previous text can arrive after the edit, with that text's line and character positions. The
 * server sends the version each publish was computed for, but vscode-languageclient ignores it and shows the
 * publish on the new text: errors appear, for a moment, on the wrong code. This is plumbing, not analysis: it only
 * drops a publish whose version is older than the open document's, and the server publishes again for every
 * change it receives, so the newer text's diagnostics follow.
 *
 * Two checks, because the client converts diagnostics asynchronously: `messageStrategy` sees each publish as it
 * arrives (with its version), and `handleDiagnostics` runs just before VS Code is given the converted list, in case
 * the document changed during the conversion. A publish without a version (the server clearing a closed document)
 * is always kept.
 */
export class StaleDiagnosticsFilter {
  /** The version of the latest publish kept for each document, by URI. */
  private readonly publishedVersions = new Map<string, number>();

  /** `currentVersion` gives the open document's version for a URI, or `undefined` when it is not open. */
  constructor(
    private readonly currentVersion: (uri: string) => number | undefined,
  ) {}

  /** For `connectionOptions.messageStrategy`. */
  readonly messageStrategy: MessageStrategy = {
    handleMessage: (message, next) => {
      if (this.keepsMessage(message)) next(message);
    },
  };

  /** For `middleware.handleDiagnostics`. */
  readonly handleDiagnostics = (
    uri: vscode.Uri,
    diagnostics: vscode.Diagnostic[],
    next: HandleDiagnosticsSignature,
  ): void => {
    const key = uri.toString();
    if (this.isOlderThanOpen(key, this.publishedVersions.get(key))) return;
    next(uri, diagnostics);
  };

  private keepsMessage(message: Message): boolean {
    const params = publishParams(message);
    if (!params) return true;
    if (typeof params.version !== "number") {
      this.publishedVersions.delete(params.uri);
      return true;
    }
    if (this.isOlderThanOpen(params.uri, params.version)) return false;
    this.publishedVersions.set(params.uri, params.version);
    return true;
  }

  private isOlderThanOpen(uri: string, version: number | undefined): boolean {
    if (version === undefined) return false;
    const current = this.currentVersion(uri);
    return current !== undefined && current > version;
  }
}

function publishParams(message: Message): PublishParams | undefined {
  // A notification has a method and no id; a request with the same method would be the server's mistake, not ours.
  const candidate = message as {
    method?: unknown;
    id?: unknown;
    params?: unknown;
  };
  if (candidate.method !== PUBLISH_DIAGNOSTICS || candidate.id !== undefined)
    return undefined;
  const params = candidate.params as Partial<PublishParams> | undefined;
  if (typeof params?.uri !== "string") return undefined;
  return { uri: params.uri, version: params.version };
}
