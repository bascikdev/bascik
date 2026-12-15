/**
 * Measure what View > All pages' thumbnails cost (src/thumbs.ts states the
 * numbers this printed): run a studio on a site, remove its kept pictures
 * (`.bascik/studio/thumbs`), then
 *
 *   node src/thumb-cost.ts http://localhost:4800 / /about /journal/
 *
 * Each address is asked for twice through GET /api/thumb: the first time
 * a picture is taken (the first of all includes the browser starting),
 * the second it is read from the kept file. One line per request: the
 * address, miss or hit, seconds and bytes. Only the studio named is asked.
 */
const [studio, ...routes] = process.argv.slice(2);
if (!studio || routes.length === 0) {
  console.error("Usage: node src/thumb-cost.ts <studio url> <route>...");
  process.exit(2);
}
const canvas = (await (await fetch(`${studio}/api/canvas`)).json()) as {
  stamp: string;
};
for (const pass of ["miss", "hit"]) {
  for (const route of routes) {
    const started = performance.now();
    const response = await fetch(
      `${studio}/api/thumb?${new URLSearchParams({ route, v: canvas.stamp })}`,
    );
    const bytes = (await response.arrayBuffer()).byteLength;
    const seconds = (performance.now() - started) / 1000;
    console.log(
      `${route} ${pass} ${response.status} ${seconds.toFixed(3)} s ${bytes} B`,
    );
  }
}
