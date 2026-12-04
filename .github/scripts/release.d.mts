export declare function release(
  args: string[],
  dependencies?: {
    run?: (command: string, args: string[]) => string;
    pause?: (ms: number) => Promise<void>;
    now?: () => number;
    registry?: (name: string, version: string) => Promise<boolean>;
    log?: (message: string) => void;
  },
): Promise<void>;
export declare const PACKAGES: ReadonlyArray<{
  id: string;
  dir: string;
  prefix: string;
  stage: number;
  changelogName?: string;
}>;
export declare function changelogSection(
  changelog: string,
  heading: string,
): string | null;
export declare function githubReleases(
  plan: ReadonlyArray<{
    id: string;
    name: string;
    version: string;
    tag: string;
    changelogName?: string;
  }>,
  changelog: string,
): Array<{
  tag: string;
  title: string;
  notes: string;
  prerelease: boolean;
  latest: boolean;
}>;
