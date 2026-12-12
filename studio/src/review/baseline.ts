/**
 * Which findings of a review are new: each is matched with the findings of
 * the page's previous review.
 *
 * Two findings are the same when their rule, the element's own file, the
 * element's descriptor (its tag and its own words, not its children's:
 * `<a> “Shop”`, or `<div>` for a row of links), whether the mark is the
 * element's own, and the file of the page that uses its component all
 * agree. Line numbers do not decide sameness, so an edit above the element
 * (which moves it down the file) does not make an old finding look new. When several
 * earlier findings share all of that (two identical buttons), the one at the
 * nearest line (and nearest use) is taken, each at most once.
 *
 * A finding that matches keeps the status it had: one that was new stays
 * new until it is fixed, so a later review does not relabel what the agent
 * introduced as "already there". A finding of the first review of a page has
 * no status (nothing to compare with) and counts as "already there" from the
 * next review on. Changing an element's own words changes its descriptor,
 * so its finding is then new; changing text inside its children does not:
 * said in the README.
 */
export type Status = "new" | "already there";

/** What the matcher reads of a finding; old trial runs lack some fields. */
export interface Comparable {
  rule: string;
  at: string | null;
  own?: boolean;
  element?: string | null;
  /** Tag and own words (rules.ts); older records have only `element`. */
  descriptor?: string | null;
  usedAt?: string | null;
  status?: Status | null;
}

const fileOf = (at: string | null | undefined): string =>
  at?.replace(/:\d+:\d+$/, "") ?? "";
const lineOf = (at: string | null | undefined): number => {
  const match = at ? /:(\d+):\d+$/.exec(at) : null;
  return match ? Number(match[1]) : 0;
};

const identity = (finding: Comparable, descriptors: boolean): string =>
  [
    finding.rule,
    fileOf(finding.at),
    finding.own ?? "",
    (descriptors ? finding.descriptor : finding.element) ?? "",
    fileOf(finding.usedAt),
  ].join("|");

const distance = (a: Comparable, b: Comparable): number =>
  Math.abs(lineOf(a.at) - lineOf(b.at)) +
  Math.abs(lineOf(a.usedAt) - lineOf(b.usedAt));

/**
 * Each current finding's status against `previous`, in order, and how many
 * previous findings are gone. O(current × same-identity previous).
 */
export function compareFindings(
  previous: readonly Comparable[],
  current: readonly Comparable[],
): { statuses: Status[]; gone: number } {
  // Records from before descriptors existed (older reviews and trial runs)
  // are compared by their element's description on both sides.
  const descriptors = [...previous, ...current].every(
    (finding) => "descriptor" in finding,
  );
  const left = new Map<string, Comparable[]>();
  for (const finding of previous) {
    const key = identity(finding, descriptors);
    left.set(key, [...(left.get(key) ?? []), finding]);
  }
  const statuses = current.map((finding): Status => {
    const candidates = left.get(identity(finding, descriptors)) ?? [];
    if (candidates.length === 0) return "new";
    let best = 0;
    for (let i = 1; i < candidates.length; i++) {
      if (
        distance(candidates[i]!, finding) < distance(candidates[best]!, finding)
      ) {
        best = i;
      }
    }
    const [matched] = candidates.splice(best, 1);
    return matched!.status ?? "already there";
  });
  let gone = 0;
  for (const list of left.values()) gone += list.length;
  return { statuses, gone };
}
