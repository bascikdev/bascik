/** Run with Node from the repo root. BASELINE names an unchanged pkg folder.
 * Each line is a measurement or a check. stdout is safe to redirect to JSONL.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  open,
  rename,
  symlink,
  readFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname, resolve } from "node:path";
import { tmpdir, loadavg } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser } from "@playwright/test";
import fc from "fast-check";
import assert from "node:assert/strict";

const mode = process.argv[2];
const out = (data: object) => console.log(JSON.stringify(data));
const now = () => performance.now();
const temp = await mkdtemp(join(tmpdir(), "bascik-edits-"));
const entries = {
  before: join(resolve(process.env.BASELINE!), "src/index.ts"),
  after: resolve("pkg/src/index.ts"),
};
type Version = keyof typeof entries;
const versions = Object.keys(entries) as Version[];
const page = "src/pages/index.html",
  css = "src/pages/site.css",
  card = "src/components/book-card.html",
  md = "content/book.md";
const html = (body: string) =>
  `<!doctype html><html><head><link rel="stylesheet" href="/site.css"></head><body><main>${body}</main></body></html>`;
const simple = (text: string) => html(`<h1>${text}</h1>`);
const build = (code: string) =>
  html(`<script data-bascik-build>${code}</script>`);
const component = (value: string) =>
  `<article>${value}</article><script src="book-card.ts"></script>`;
const styles = (value: string) => `main::before{content:"${value}"}`;
const helper = "src/helper.ts",
  api = "src/api/book.ts";
const route = (n: number) =>
  `import {title} from "../helper.ts";export const GET=()=>new Response(title+"${n}");`;
const phases = ["pre", "parallel", "post"];
const config = (exec: boolean) =>
  `export default ${JSON.stringify({ generate: { sitemap: false, robots: false }, pipeline: { workers: false, watchPaths: ["content/"], exec: exec ? phases.map((phase) => ({ script: phase + ".ts", phase, watch: ["inputs/"] })) : [] } })};`;
async function put(root: string, file: string, body: string | Buffer) {
  const path = join(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
}
async function fixture(exec = false) {
  const root = await mkdtemp(join(temp, "site-"));
  const files: Record<string, string> = {
    "bascik.config.ts": config(exec),
    [page]: simple("Start"),
    [css]: styles("Initial"),
    [card]: component("First"),
    [md]: "Title",
    [helper]: 'export const title="Book";',
    [api]: route(0),
    "src/pages/read.html": build(
      'import {readFileSync} from "node:fs";export default ()=>readFileSync("content/book.md","utf8")',
    ),
    "src/pages/script.html": build('export default ()=>"Written"'),
    "src/components/book-card.css": "article{color:green}",
    "src/components/book-card.ts": "document.title='Book'",
    "inputs/title.txt": "First",
    "src/pages/library.html": html("<book-card />"),
  };
  for (let i = 0; i < 30; i++)
    files[`src/pages/item${i}.html`] = html("<book-card />");
  if (exec)
    for (const phase of phases)
      files[phase + ".ts"] =
        `import {appendFileSync,writeFileSync} from "node:fs";appendFileSync("runs","${phase}\\n");${phase === "pre" ? 'writeFileSync("content/generated.md",String(Date.now()))' : ""}`;
  for (const [file, body] of Object.entries(files)) await put(root, file, body);
  return root;
}
type Event = {
  at: number;
  kind: string;
  ms: number;
  waitMs?: number;
  files: string[];
  url: string;
};
async function until(check: () => unknown, label: string) {
  const end = now() + 20000;
  do {
    if (await check()) return;
    await sleep(10);
  } while (now() < end);
  throw Error("Did not observe " + label);
}
const stops = new Set<() => Promise<void>>();
async function start(
  version: Version,
  root: string,
  duringBoot?: () => Promise<void>,
) {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const addr = probe.address();
  if (!addr || typeof addr === "string") throw Error("no port");
  await new Promise<void>((done) => probe.close(() => done()));
  const child = spawn(process.execPath, [entries[version], "--events", "-"], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_SERVER_HOST: "127.0.0.1",
      BASCIK_SERVER_PORT: String(addr.port),
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
    await exited;
    stops.delete(stop);
  };
  stops.add(stop);
  const events: Event[] = [];
  let log = "";
  child.stderr.on("data", (chunk) => (log = (log + chunk).slice(-8000)));
  createInterface({ input: child.stdout }).on("line", (line) => {
    events.push({ ...JSON.parse(line), at: now() });
  });
  const ready = () => events.find((e) => e.kind === "ready");
  try {
    if (duringBoot) await duringBoot();
    await until(() => {
      if (child.exitCode !== null) throw Error("exit " + child.exitCode);
      return ready();
    }, "ready");
  } catch (e) {
    throw Error(log, { cause: e });
  }
  const url = new URL(ready()!.url).origin;
  const get = async (path = "/") => (await fetch(url + path)).text();
  return {
    version,
    root,
    url,
    get,
    events,
    stop,
    log: () => log,
    pid: child.pid!,
    save: (path: string, body: string) => writeFile(join(root, path), body),
  };
}
type Site = Awaited<ReturnType<typeof start>>;
let browser: Browser;
async function connect(site: Site, path = "/") {
  const tab = await browser.newPage();
  const seen: { at: number; text: string }[] = [];
  await tab.exposeFunction("recordFrame", (text: string) =>
    seen.push({ at: now(), text }),
  );
  await tab.addInitScript(`addEventListener('DOMContentLoaded',()=>requestAnimationFrame(()=>{
 const main=document.querySelector("main");
 const text=(main?getComputedStyle(main,'::before').content:"")+" "+(main?.innerText??"");
 window.recordFrame(text.length>150?text.slice(0,100)+text.slice(-50):text);
 }))`);
  await tab.goto(site.url + path);
  await until(() => seen.length, "initial frame");
  return { tab, seen };
}
const kinds = [
  { name: "simple", file: page, path: "/", render: simple },
  {
    name: "script",
    file: "src/pages/script.html",
    path: "/script",
    render: (text: string) => build(`export default ()=>"${text}"`),
  },
  { name: "component", file: card, path: "/library", render: component },
  { name: "stylesheet", file: css, path: "/", render: styles },
  { name: "markdown", file: md, path: "/read", render: (text: string) => text },
];
function summary(numbers: number[]) {
  const values = numbers.toSorted((a, b) => a - b);
  return [
    (values[Math.floor((values.length - 1) / 2)] +
      values[Math.floor(values.length / 2)]) /
      2,
    values[Math.ceil(values.length * 0.9) - 1],
    values.at(-1)!,
  ].map((x) => +x.toFixed(2));
}
async function timing() {
  const sites = await Promise.all(
    versions.map(async (v) => start(v, await fixture())),
  );
  for (const kind of kinds) {
    const sessions = await Promise.all(
      sites.map(async (site) => ({
        site,
        ...(await connect(site, kind.path)),
      })),
    );
    const offsets = sites.map((site) => site.events.length);
    const measurements = sites.map(() => ({
      event: [] as number[],
      frame: [] as number[],
      work: [] as number[],
    }));
    for (let round = 0; round <= 30; round++)
      for (const [i, { site, seen }] of sessions.entries()) {
        const marker = kind.name + round + "end";
        const from = site.events.length;
        const body = kind.render(marker);
        const t = now();
        await site.save(kind.file, body);
        const rebuilt = () =>
          site.events
            .slice(from)
            .find((e) => e.kind === "rebuild" && e.files.includes(kind.file));
        const shown = () => seen.find((e) => e.text.includes(marker));
        try {
          await until(() => rebuilt() && shown(), kind.name + marker);
        } catch (error) {
          out({ seen, events: site.events.slice(from), log: site.log() });
          throw error;
        }
        const event = rebuilt()!.at - t,
          frame = shown()!.at - t,
          work = rebuilt()!.ms;
        if (round) {
          out({
            version: site.version,
            kind: kind.name,
            round,
            event,
            frame,
            work,
            wait: rebuilt()!.waitMs,
          });
          measurements[i].event.push(event);
          measurements[i].frame.push(frame);
          measurements[i].work.push(work);
        }
      }
    // A trailing reload can land after the first frame, even on the
    // last save. Record each frame and notification to make it visible.
    await sleep(200);
    for (const [i, { site, tab, seen }] of sessions.entries()) {
      await tab.close();
      const rebuilds = site.events
        .slice(offsets[i])
        .filter((e) => e.kind === "rebuild");
      out({ history: kind.name, version: site.version, seen, rebuilds });
      const m = measurements[i];
      out({
        summary: kind.name,
        version: site.version,
        event: summary(m.event),
        frame: summary(m.frame),
        work: summary(m.work),
        frames: seen.length,
        builds: rebuilds.length,
        load: loadavg(),
      });
    }
  }
  const cpu = (site: Site) =>
    execFileSync("ps", ["-p", String(site.pid), "-o", "time="], {
      encoding: "utf8",
    })
      .trim()
      .split(":")
      .reduce((x, t) => x * 60 + Number(t), 0);
  // Let build cleanup and the check for gone pages finish.
  await sleep(5000);
  const initial = sites.map(cpu);
  const t = now();
  await sleep(20000);
  for (const [i, site] of sites.entries())
    out({
      summary: "idle",
      version: site.version,
      cpuSeconds: cpu(site) - initial[i],
      elapsed: now() - t,
      load: loadavg(),
    });
  for (const site of sites) await site.stop();
}
const gaps = [0, 1, 5, 10, 30, 60, 100, 150, 300];
async function edge(version: Version) {
  const root = await fixture();
  const shared = await mkdtemp(join(temp, "shared-"));
  await put(shared, "author-note.html", "<aside>Author</aside>");
  await symlink(shared, join(root, "src/components/shared"), "dir");
  await put(root, "src/pages/author.html", html("<author-note />"));
  await put(
    root,
    "src/pages/slow.html",
    build(
      'import {writeFileSync} from "node:fs";export default async()=>{writeFileSync("started","");await new Promise(r=>setTimeout(r,1000));return "Boot"}',
    ),
  );
  const site = await start(version, root, async () => {
    await until(() => existsSync(join(root, "started")), "boot script");
    await put(root, page, simple("DuringBoot"));
  });
  const check = async (label: string, path: string, marker: string) => {
    try {
      await until(async () => (await site.get(path)).includes(marker), label);
    } catch (error) {
      out({
        label,
        body: (await site.get(path)).slice(0, 500),
        log: site.log(),
      });
      throw error;
    }
    out({ version, check: label });
  };
  await check("boot", "/", "DuringBoot");
  out({ version, bootErrors: site.events.filter((e) => e.kind === "error") });
  const { tab, seen } = await connect(site);
  let overlays = 0;
  await tab.exposeFunction("noticeError", () => {
    overlays++;
  });
  const observe = `(()=>{
    let visible = false;
    new MutationObserver(()=>{
      const showing = !!document.querySelector("#bascik-build-error-overlay[open]");
      if(showing && !visible) window.noticeError();
      visible = showing;
    }).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:["open"]});
  })()`;
  await tab.addInitScript(observe);
  await tab.evaluate(observe);
  let serial = 0;
  const file = join(root, page);
  const write = async (
    name: string,
    gap: number,
    pieces: number,
    bytes = 0,
  ) => {
    const marker = "Page" + ++serial + "end";
    const full = simple(marker + "x".repeat(bytes) + "Complete");
    const first = seen.length,
      earlierOverlays = overlays,
      from = site.events.length;
    if (name === "atomic") {
      await put(root, "swap", full);
      await rename(join(root, "swap"), file);
    } else if (name === "backup" || name === "delete-create") {
      if (name === "backup") await rename(file, join(root, "backup"));
      else await rm(file);
      await sleep(gap);
      await writeFile(file, full);
    } else if (name === "repeat") {
      for (let n = 1; n < pieces; n++) {
        await writeFile(file, simple(marker + "v" + n + "Complete"));
        await sleep(gap);
      }
      await writeFile(file, full);
    } else if (name === "save") await writeFile(file, full);
    else {
      const handle = await open(file, "w");
      try {
        if (pieces === 1) await sleep(gap);
        const firstCut = full.indexOf(marker) + marker.length;
        for (let n = 0; n < pieces; n++) {
          if (n) await sleep(gap);
          const cut = (i: number) =>
            i === 0
              ? 0
              : i === pieces
                ? full.length
                : firstCut +
                  Math.floor(
                    ((full.length - firstCut) * (i - 1)) / (pieces - 1),
                  );
          await handle.writeFile(full.slice(cut(n), cut(n + 1)));
        }
      } finally {
        await handle.close();
      }
    }
    try {
      await until(
        () =>
          seen.at(-1)?.text.includes(marker + (bytes ? "xxx" : "Complete")) &&
          seen.at(-1)?.text.endsWith("Complete"),
        name + marker,
      );
      await until(
        async () =>
          (await site.get()).includes(marker + "x".repeat(bytes) + "Complete"),
        name + " final bytes",
      );
    } catch (e) {
      out({
        version,
        name,
        gap,
        pieces,
        seen: seen.slice(first),
        events: site.events.slice(from),
        log: site.log(),
      });
      throw e;
    }
    await sleep(180);
    const frames = seen.slice(first).map((x) => x.text);
    out({
      version,
      name,
      gap,
      pieces,
      frames,
      partial: frames.filter((x) => !x.includes("Complete")).length,
      overlays: overlays - earlierOverlays,
      errors: site.events.slice(from).filter((e) => e.kind === "error").length,
      builds: site.events.slice(from).filter((e) => e.kind === "rebuild")
        .length,
    });
    assert(frames.at(-1)?.includes(marker + (bytes ? "xxx" : "Complete")));
    if (name === "save") assert.equal(frames.length, 1);
    if (name === "repeat") {
      let last = 0;
      for (const frame of frames) {
        const value = Number(/endv(\d+)/.exec(frame)?.[1] ?? pieces);
        assert(value >= last);
        last = value;
      }
    }
  };
  for (let i = 0; i < 5; i++) await write("save", 0, 1);
  for (const pieces of [1, 2, 10])
    for (const gap of gaps) await write("split", gap, pieces);
  await write("large", 60, 10, 2 * 1024 * 1024);
  for (const kind of ["atomic", "backup", "delete-create"])
    await write(kind, 20, 1);
  for (const gap of [5, 20, 50, 80, 120, 160, 200])
    await write("repeat", gap, 2);
  await write("repeat", 15, 30);
  const earlierOverlays = overlays;
  const bad = build('export default ()=>{throw Error("Interrupted")}');
  const beforeError = site.events.length;
  await site.save(page, bad);
  await sleep(75);
  await site.save(page, simple("Repaired"));
  await until(() => seen.at(-1)?.text.includes("Repaired"), "quick fix");
  out({
    version,
    check: "quick",
    overlays: overlays - earlierOverlays,
    errors: site.events.slice(beforeError).filter((e) => e.kind === "error")
      .length,
  });
  assert.equal(overlays, earlierOverlays);
  const brokenAt = now();
  await site.save(page, bad);
  await tab.locator("#bascik-build-error-overlay").waitFor();
  const shownAfter = now() - brokenAt;
  await site.save(page, simple("Fixed"));
  await until(() => seen.at(-1)?.text.includes("Fixed"), "persistent fix");
  await tab.locator("#bascik-build-error-overlay").waitFor({ state: "hidden" });
  out({ version, check: "real error and fix", shownAfter });
  await tab.close();
  await Promise.all([
    site.save(page, html("Together<book-card />")),
    site.save(card, component("Pair")),
  ]);
  await check("pair", "/", "Pair");
  await Promise.all([
    site.save(card, component("Group")),
    site.save(card.replace(".html", ".css"), "article{color:purple}"),
    site.save(card.replace(".html", ".ts"), "document.title='GroupTitle'"),
  ]);
  await check("component", "/item29", "GroupTitle");
  await check("style", "/", "purple");
  await check("markup", "/", "Group");
  await put(shared, "author-note.html", "<aside>Changed</aside>");
  await check("symlink", "/author", "Changed");
  // Unlike a page missing its body, each prefix is legal component markup.
  const preview = await connect(site, "/library");
  for (const gap of gaps) {
    const start = preview.seen.length;
    const handle = await open(join(root, card), "w");
    const marker = "Part" + gap + "end";
    try {
      await handle.writeFile("<article>" + marker + "</article>");
      await sleep(gap);
      await handle.writeFile("<aside>Complete</aside>");
    } finally {
      await handle.close();
    }
    await until(
      () =>
        preview.seen.at(-1)?.text.includes(marker) &&
        preview.seen.at(-1)?.text.includes("Complete"),
      "valid prefix",
    );
    await sleep(180);
    const frames = preview.seen.slice(start).map((x) => x.text);
    out({
      version,
      name: "valid prefix",
      gap,
      frames,
      partial: frames.filter((x) => !x.includes("Complete")).length,
    });
  }
  await preview.tab.close();
  await check("api", "/api/book", "Book0");
  await site.save(helper, 'export const title="Edited";');
  await check("helper", "/api/book", "Edited0");
  await site.save(api, route(1));
  await check("route", "/api/book", "Edited1");
  await site.save("bascik.config.ts", config(false) + "\n");
  await until(() => site.log().includes("Config file changed"), "config");
  out({ version, check: "config" });
  await put(root, "src/pages/cover.png", Buffer.from([137, 80, 78, 71, 1]));
  await until(
    async () =>
      Buffer.from(
        await (await fetch(site.url + "/cover.png")).arrayBuffer(),
      ).equals(Buffer.from([137, 80, 78, 71, 1])),
    "image",
  );
  out({ version, check: "image" });
  const folder = join(root, "src/pages/new");
  await put(folder, "book.html", simple("Added"));
  await check("new", "/new/book", "Added");
  await rename(join(folder, "book.html"), join(folder, "next.html"));
  await check("rename", "/new/next", "Added");
  const gone = async (path: string) =>
    until(
      async () => (await fetch(site.url + path)).status === 404,
      "deleted " + path,
    );
  await gone("/new/book");
  await rm(folder, { recursive: true });
  await gone("/new/next");
  await put(folder, "next.html", simple("Recreated"));
  await check("recreate", "/new/next", "Recreated");
  await rm(join(folder, "next.html"));
  await gone("/new/next");
  out({ version, check: "delete" });
  await rm(join(root, "started"));
  await site.save(
    page,
    build(
      'import {writeFileSync} from "node:fs";export default async()=>{writeFileSync("started","");await new Promise(r=>setTimeout(r,1000));return "Slow"}',
    ),
  );
  await until(() => existsSync(join(root, "started")), "slow edit");
  await site.save(page, simple("Last"));
  await site.save(card, component("LastCard"));
  await check("slow", "/", "Last");
  await check("trailing", "/item2", "LastCard");
  await site.stop();
  const other = await fixture(true);
  const exec = await start(version, other);
  const runs = async () =>
    (await readFile(join(other, "runs"), "utf8")).trim().split("\n");
  await sleep(500);
  for (const size of [1, 50, 500]) {
    const from = (await runs()).length;
    await Promise.all(
      Array.from({ length: size }, (_, i) =>
        put(other, `inputs/title${i}.txt`, String(size)),
      ),
    );
    await until(
      async () => (await runs()).slice(from).includes("post"),
      "post",
    );
    await sleep(1000);
    const entries = (await runs()).slice(from);
    out({ version, check: "exec", size, entries });
    for (const phase of phases)
      assert(
        entries.filter((x) => x === phase).length > 0 &&
          entries.filter((x) => x === phase).length < 5,
      );
  }
  await exec.stop();
}
const book = (i: number) => `src/pages/b${i}.html`;
async function bursts(version: Version, round: number) {
  for (const count of [50, 500]) {
    const root = await fixture();
    const fill = (value: string) =>
      Promise.all(
        Array.from({ length: count }, (_, i) =>
          put(root, book(i), simple(value + i + "end")),
        ),
      );
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Bascik",
          "-c",
          "user.email=bench@example.invalid",
          "-c",
          "commit.gpgSign=false",
          ...args,
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
          },
        },
      );
    await fill("First");
    git("init", "-q", "-b", "first");
    git("add", "src");
    git("commit", "-qm", "first");
    git("switch", "-qc", "next");
    await fill("Next");
    git("commit", "-qam", "next");
    const site = await start(version, root);
    for (const name of ["write", "checkout"]) {
      const from = site.events.length,
        startTime = now();
      if (name === "write") await fill("Written");
      // Only this temporary fixture has uncommitted files, all made above.
      else git("checkout", "-q", "-f", "first");
      const want = name === "write" ? "Written" : "First";
      const pending = new Set(Array.from({ length: count }, (_, i) => i));
      await until(
        async () => {
          await Promise.all(
            Array.from({ length: 12 }, async (_, j) => {
              for (let i = j; i < count; i += 12)
                if (
                  pending.has(i) &&
                  (await site.get("/b" + i)).includes(want + i + "end")
                )
                  pending.delete(i);
            }),
          );
          return !pending.size;
        },
        name + " " + count,
      );
      const all = now() - startTime;
      await sleep(600);
      const events = site.events
        .slice(from)
        .filter((e) => e.kind === "rebuild");
      out({
        summary: name,
        round,
        count,
        version,
        all,
        builds: events.length,
        last: events.at(-1)!.at - startTime,
        load: loadavg(),
        events,
      });
    }
    await site.stop();
  }
}
// The total number of pages should not affect an edit used by only one.
async function groups() {
  const title = "src/lib/title.ts";
  const routes = "src/pages/books/[slug].html";
  const routeBody = (value: string) =>
    '<script data-bascik-routes>export default ()=>[{ params:{slug:"atlas"} }];</script>' +
    simple(value);
  const author = "src/components/author-card.html";
  const authorBody = (value: string) => "<section>" + value + "</section>";
  const bookCss = card.replace(".html", ".css"),
    bookTs = card.replace(".html", ".ts");
  const authorCss = author.replace(".html", ".css");
  const slow = "src/pages/slow.html";
  for (const scenario of ["default", "many", "workers", "exec"]) {
    const sites: Site[] = [];
    for (const version of versions) {
      const root = await mkdtemp(join(temp, "library-"));
      const pipeline = {
        workers: scenario === "workers",
        watchPaths: [title],
        exec:
          scenario === "exec"
            ? [{ script: "post.ts", phase: "post", watch: ["src/components/"] }]
            : [],
      };
      await put(
        root,
        "bascik.config.ts",
        "export default " + JSON.stringify({ pipeline }),
      );
      await put(root, "post.ts", 'console.log("Checked")');
      await put(root, card, component("Initial"));
      await put(root, author, authorBody("First"));
      await put(root, bookCss, "article{color:red}");
      await put(root, authorCss, "section{color:blue}");
      await put(root, bookTs, "document.title='Book'");
      const count = scenario === "many" ? 250 : 8;
      for (let i = 0; i < count; i++)
        await put(
          root,
          "src/components/part-" + i + ".html",
          "<div><slot></slot></div>",
        );
      const parts =
        "<part-0>Book</part-0><part-1>Title</part-1><part-2>Author</part-2>".repeat(
          6,
        );
      for (let i = 0; i < 600; i++)
        await put(
          root,
          book(i),
          html(
            (i === 0 ? "<book-card />" : i === 1 ? "<author-card />" : "") +
              parts,
          ),
        );
      await put(root, title, 'export const name="First";');
      await put(
        root,
        "src/pages/title.html",
        build('import {name} from "@/lib/title.ts";export default ()=>name;'),
      );
      await put(root, routes, routeBody("Atlas"));
      await put(root, slow, simple("Before"));
      sites.push(await start(version, root));
    }
    type Edits = Record<string, string | null>;
    async function measure(
      name: string,
      change: (value: string, n: number) => Edits,
      urls: string[],
      rounds = 6,
    ) {
      const times = { before: [] as number[], after: [] as number[] };
      for (let n = 1; n <= rounds; n++) {
        const value = name + n + "end";
        const edits = change(value, n);
        for (const site of sites) {
          const { version, events, root } = site;
          // A new version on an unrelated page reveals a full build even
          // when the work happens to be fast on this machine.
          const unrelated = async () => {
            const body = await site.get("/b599");
            const stamp = /data-bascik-live-reload-version="?([0-9]+)/.exec(
              body,
            );
            assert(stamp, "unrelated page has no version");
            return stamp[1];
          };
          const untouched = await unrelated();
          const from = events.length;
          const startTime = now();
          if (name === "during") {
            await site.save(
              slow,
              build(
                'import {writeFileSync} from "node:fs"; export default async()=>{ writeFileSync("started","' +
                  value +
                  '"); await new Promise(r=>setTimeout(r,1000));return "Slow' +
                  n +
                  '"}',
              ),
            );
            await until(
              async () =>
                (await readFile(join(root, "started"), "utf8").catch(
                  () => "",
                )) === value,
              "slow script",
            );
          }
          await Promise.all(
            Object.entries(edits).map(([path, text]) =>
              text === null ? rm(join(root, path)) : site.save(path, text),
            ),
          );
          const rebuilds = () =>
            events.slice(from).filter((e) => e.kind === "rebuild");
          try {
            await until(() => {
              const found = rebuilds();
              return (
                Object.keys(edits).every((path) =>
                  found.some((e) => e.files.includes(path)),
                ) &&
                (name !== "during" || found.length >= 2)
              );
            }, name + " rebuilds");
            await sleep(180);
            if (!name.startsWith("add") && name !== "delete")
              assert.equal(
                await unrelated(),
                untouched,
                "rebuilt an unrelated page",
              );
            for (const url of urls) {
              if (name === "delete")
                assert.equal((await fetch(site.url + url)).status, 404);
              else
                assert(
                  (await site.get(url)).includes(value),
                  url + " missing " + value,
                );
            }
          } catch (error) {
            out({
              scenario,
              name,
              version,
              events: events.slice(from),
              log: site.log(),
            });
            throw error;
          }
          const builds = rebuilds();
          const elapsed = builds.at(-1)!.at - startTime;
          times[version].push(elapsed);
          out({ scenario, name, version, n, elapsed, builds });
        }
      }
      out({
        summary: scenario + " " + name,
        before: summary(times.before),
        after: summary(times.after),
        rounds,
        load: loadavg(),
      });
    }
    await measure("single", (v) => ({ [card]: component(v) }), ["/b0"]);
    await measure(
      "companions",
      (v, n) => ({
        [card]: component(v),
        [bookCss]: "article{color:rgb(" + n + ",0,0)}",
        [bookTs]: "document.title='" + v + "'",
      }),
      ["/b0"],
    );
    await measure(
      "pair",
      (v, n) => ({
        [card]: component(v),
        [author]: authorBody(v),
        [bookCss]: "article{color:rgb(" + n + ",1,0)}",
        [authorCss]: "section{color:rgb(" + n + ",2,0)}",
      }),
      ["/b0", "/b1"],
    );
    if (scenario === "default") {
      await measure(
        "mixed",
        (v) => ({
          [card]: component(v),
          [book(2)]: simple(v),
          [title]: 'export const name="' + v + '";',
        }),
        ["/b0", "/b2", "/title"],
      );
      await measure("route", (v) => ({ [routes]: routeBody(v) }), [
        "/books/atlas",
      ]);
      for (let n = 1; n <= 3; n++) {
        await measure(
          "add" + n,
          (v) => ({ [book(600)]: simple(v) }),
          ["/b600"],
          1,
        );
        await measure("delete", () => ({ [book(600)]: null }), ["/b600"], 1);
      }
      await measure(
        "during",
        (v) => ({ [slow]: simple(v), [book(3)]: simple(v) }),
        ["/slow", "/b3"],
        3,
      );
    }
    for (const site of sites) await site.stop();
  }
}

async function random(version: Version) {
  const seed = 19860714;
  const arbitrary = fc.array(
    fc.array(
      fc.record({ gap: fc.integer({ min: 0, max: 45 }), atomic: fc.boolean() }),
      { minLength: 3, maxLength: 8 },
    ),
    { minLength: 8, maxLength: 16 },
  );
  let round = 0;
  await fc.assert(
    fc.asyncProperty(arbitrary, async (writers) => {
      const root = await mkdtemp(join(temp, "random-"));
      await put(root, "bascik.config.ts", config(false));
      await put(root, md, "Book");
      for (const [i] of writers.entries())
        await put(root, book(i), simple("V0end"));
      const site = await start(version, root);
      try {
        const last = writers.map(() => 0);
        let samples = 0;
        const sample = async () => {
          await Promise.all(
            writers.map(async (_, i) => {
              const body = await site.get("/b" + i);
              const value = Number(/V(\d+)end/.exec(body)?.[1]);
              assert(value >= last[i], `book ${i}: ${last[i]} -> ${value}`);
              last[i] = value;
              samples++;
            }),
          );
        };
        let done = false;
        const writing = Promise.all(
          writers.map(async (steps, i) => {
            for (const [n, { gap, atomic }] of steps.entries()) {
              await sleep(gap);
              const value = simple("V" + (n + 1) + "end");
              if (atomic) {
                await site.save("swap" + i, value);
                await rename(join(root, "swap" + i), join(root, book(i)));
              } else await site.save(book(i), value);
            }
          }),
        ).finally(() => {
          done = true;
        });
        try {
          while (!done) {
            await sample();
            await sleep(10);
          }
        } finally {
          await writing;
        }
        await until(async () => {
          await sample();
          return writers.every((w, i) => last[i] === w.length);
        }, "last versions");
        await sleep(350);
        await sample();
        const bodies = await Promise.all(
          writers.map((_, i) => site.get("/b" + i)),
        );
        await site.stop();
        const fresh = await start(version, root);
        try {
          for (const [i, actual] of bodies.entries()) {
            const normalize = (body: string) =>
              body.replace(/data-bascik-live-reload-version="?\d+"?/g, "");
            assert.equal(
              normalize(actual),
              normalize(await fresh.get("/b" + i)),
            );
          }
        } finally {
          await fresh.stop();
        }
        out({
          version,
          seed,
          round: ++round,
          writers: writers.length,
          writes: writers.flat().length,
          samples,
        });
      } finally {
        await site.stop();
      }
    }),
    { seed, numRuns: 25 },
  );
}
try {
  assert(!process.env.CHOKIDAR_USEPOLLING);
  out({ mode, load: loadavg(), node: process.version });
  if (mode === "timing" || mode === "edge") {
    assert(process.env.BENCH_CHROMIUM);
    browser = await chromium.launch({
      executablePath: process.env.BENCH_CHROMIUM,
    });
  }
  if (mode === "timing") await timing();
  else if (mode === "groups") await groups();
  else if (mode === "bursts") {
    for (let round = 1; round <= 5; round++)
      for (const version of versions) await bursts(version, round);
  } else
    for (const version of versions) {
      if (mode === "edge") await edge(version);
      else if (mode === "random") await random(version);
      else throw Error("expected timing, edge, random, groups or bursts");
    }
  out({ summary: mode, passed: true, load: loadavg() });
} finally {
  await browser!?.close();
  for (const stop of stops) await stop();
  await rm(temp, { recursive: true, force: true });
}
