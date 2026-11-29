export declare const SHIPPED: Record<string, string[]>;
export declare const TEST_ONLY: string[];
export declare const DEV_ONLY_FIELDS: string[];
export interface UnreleasedChange {
  id: string;
  dir: string;
  name: string;
  version: string;
  tag: string;
  files: string[];
  fields: string[];
}
export declare function changedFields(
  released: Record<string, unknown>,
  current: Record<string, unknown>,
): string[];
export declare function unreleasedChanges(dependencies?: {
  run?: (args: string[]) => string;
  manifestOf?: (dir: string) => Record<string, unknown>;
}): UnreleasedChange[];
export declare function describe(changes: UnreleasedChange[]): string;
