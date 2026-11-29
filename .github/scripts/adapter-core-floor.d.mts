export declare const CORE: "@bascik/bascik";
export declare function coreFloor(packageJson: {
  name?: string;
  peerDependencies?: Record<string, string>;
}): { range: string; floor: string };
export declare function linkedEntries(names: string[]): string[];
export declare function isInside(path: string, dir: string): boolean;
export declare function main(argv?: string[]): void;
