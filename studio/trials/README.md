# Studio trials

The studio has no chat: a person talks to their own agent (Claude Code, Copilot CLI, a local model), and the agent works on the studio through its MCP server while the studio window sits beside it. A trial simulates exactly that, end to end, and measures what comes out. It is how the studio is developed: run the trials, read what the agent did and what appeared on the canvas, fix what in the studio made it go wrong, run them again.

```sh
yarn pkg:build                                   # the studio runs the workspace's Bascik
yarn workspace @bascik/studio trial              # every trial with every builder that is available
yarn workspace @bascik/studio trial --trial phone-wrap --builder claude
yarn workspace @bascik/studio trial --builder claude --claude-model haiku --run my-run
```

Options: `--trial id[,id]`, `--builder claude|copilot|local[,…]`, `--claude-model` (default `sonnet`), `--copilot-model` (default `auto`), `--local-model` (default `flash-next`), `--run <name>` (default: the time; several processes, one per builder, can share one run and its summary), `--rescore <run>` (measure a finished run's idiom and `bascik --build` again from its saved files, without a model, after a check changes). Output goes to `studio/.try/<run>/` (git-ignored): `summary.md` and `summary.json` across trials and builders, and per trial and builder `report.md`, `report.json`, `transcript.md`, `calls.jsonl`, the CLI's raw output per turn, screenshots per turn, every text file at the start and after each turn (`turn-N/files.json`, which `--rescore` reads), `studio.log` and the scratch `project/`.

## What a trial is

One entry in `trials.ts`:

- **A starting project** (`base`, a folder under `examples/`), copied to the run's folder with `examples/components` beside it as `../components`, as the starter's config names it. Never edited in place.
- **`prepare`**: files written or removed before the first line (a seeded component, a page with a defect, a page taken away for a rebuild).
- **The person's lines**, as someone who is not a developer would say them: no file names, no CSS words. The first is the brief; the rest react to what is on the canvas ("the prices are hard to spot"). A line can carry an **action** in the studio window first (click the second card in a frame, as the person would with Select on), and can send the **reference screenshot**.
- **`reference`** (rebuild trials): a page of the base project, screenshotted at 390, 768 and 1440 before `prepare` removes it. The agent gets the person's description and the 1440 picture, never the file.
- **`focus`**: the page the person means. **`goodResult`**: what a good outcome would be, for the reader; it is not scored.

To add one, add an entry to `TRIALS`. Write the lines the way the person would talk; put every seeded file in `prepare`; use made-up names and prices.

## The run, step by step

1. Copy the project; start the studio (`src/cli.ts`) on two free ports; wait for both servers.
2. Open the studio window in headless Chromium, one tab 1440 wide and one 720 wide, kept open for the whole trial so the view stays where the person left it.
3. Screenshot the reference (if any), then apply `prepare`.
4. Record the start: every text file under `project/src` and `components/`, the site's tokens (`list_tokens`' reader), the studio's review of the focus page (the **baseline**: findings that were there before the agent), and the studio window.
5. Write an MCP config whose one server is `trials/logged-mcp.ts`: the studio's MCP server with the same tools and instructions as `bascik-studio mcp`, plus a log line per tool call.
6. For each line: do its action in the studio window, give the line to the builder (resuming its session), then measure (below) and screenshot the studio window again.
7. Stop the studio, run `bascik --build` on the project with the workspace's CLI, compare with the reference, write the report.

## The builders

Each is detected at run time; one that cannot run gives the row `not available: <why>`. Every builder is confined to the studio's MCP tools, so a trial measures the studio, not the agent's own editor.

| Builder   | How it runs                                                                                                                                                                                                                                                                                                                                                 | How it is confined                                                                                                                                                                                                                                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude`  | Claude Code headless: `claude -p --input-format stream-json --output-format stream-json --mcp-config <file>`, first turn `--session-id <uuid>`, then `--resume <uuid>`. Found on `PATH`, at `CLAUDE_BIN`, or the copy the Claude desktop app keeps.                                                                                                         | `--strict-mcp-config` (no other server), `--tools ""` (no built-in tools: no shell, no file edits), `--allowedTools mcp__bascik-studio`, `--permission-mode dontAsk`, `--setting-sources ""` and `--disable-slash-commands` (no settings, hooks, CLAUDE.md or skills of the machine), `--max-budget-usd 3` per turn. Images go in the stream-json message. |
| `copilot` | GitHub Copilot CLI: `copilot -p <line> --output-format json --additional-mcp-config @<file> --session-id <uuid>` (the same id resumes).                                                                                                                                                                                                                     | `--available-tools=bascik-studio-<tool>,…` (the model sees only the studio's tools), `--allow-tool bascik-studio`, `--disable-builtin-mcps`, `--no-custom-instructions`, `--no-ask-user`, and always `--deny-tool 'shell(git push)' 'shell(git commit)' 'shell(git stash)' 'shell(gh)'`. Images go with `--attachment`.                                    |
| `local`   | The local model through Copilot CLI as its MCP harness (`copilot help providers-env`): `COPILOT_PROVIDER_BASE_URL` (the oMLX server, `LOCAL_LLM_BASE_URL` or `http://127.0.0.1:8000/v1`), `COPILOT_MODEL`, `COPILOT_OFFLINE=true`; the server's key is read by `COPILOT_PROVIDER_API_KEY_COMMAND` through `~/github/local-llm-bridge`, never by the runner. | As `copilot`.                                                                                                                                                                                                                                                                                                                                              |

Copilot CLI passes an MCP server's `instructions` to the model only for allow-listed servers (`--allow-all-mcp-server-instructions` turns that on). The trials run Copilot as a person would by default, without the flag, so what the studio says only in its instructions may not reach a Copilot user; the report's findings show whether that matters.

**The person** is scripted (v1): the same lines every run, for comparison between runs. A model-played person that looks at the canvas and answers is a marked seam at the end of `builders.ts`, not built.

## What is measured, and how

With no model in the loop, after every turn:

- **Review findings**: the studio's own `reviewPage()` on the focus page, every page the trial changed, and every page that uses a changed component (at most 4), with its screenshots at 390, 768 and 1440. "New" findings are those the studio's own matcher (`src/review/baseline.ts`) finds no baseline finding for, page by page: rule and element identity (the element's file and description, whether the mark is its own, the file of the page that uses its component), not line numbers, so an edit that moves an old finding down its file does not make it new. Runs before `fix1` matched by rule and line, so their "new" counts include old findings whose line moved (rebuild2 copilot: 3 "new" were the baseline header finding at line 80 instead of 74).
- **Idiom** (`idiom.ts`, each rule stated there and unit tested). The rules about values and repeats read only files the agent created or changed, so the starter's own components never count against it:
  - `style=` attributes in pages and components (start tags with an attribute named `style`). Must be 0.
  - Repeated markup: the same shape (tag, classes, children's shapes; text ignored) with at least 3 elements inside, 3 or more times in one page or component, outermost only; component tags never count.
  - Token values written raw: a value in component CSS (colors: `#hex`, `rgb()`, `hsl()`, `oklch()`; lengths in px, rem, em) equal to a token's value or to one arm of its `light-dark()`. A `var(--x, fallback)` fallback and a custom property declaration do not count.
  - Raw colors: every literal color in component CSS, token or not (a color off the site's palette, which also misses the dark theme).
  - Global stylesheets edited: CSS under `src/pages` changed, which is styling written site-wide instead of in a component.
  - A class on a component tag in a page (an inherited class stays global and never matches the component's scoped rule).
  - Components and variants (`[data-variant="…"]` in a component) in all and created since the start; created components named like an existing one plus a suffix (a copy where a variant was meant); tokens the site declares that pages and components use as `var(--name)`.
- **Tool calls** (from `logged-mcp.ts`, which also records each reply's size as a client receives it, text plus image base64, as `replyChars` from `fix1` on): which tools, in order, failures and their messages, how many, how many changed something, whether `review_page` was called after the turn's last change, the finding counts its reviews returned, and whether the last review came back cleaner than the first.
- **Time** of each turn (wall clock of the CLI run), and **tokens** when the CLI reports them (Claude Code's result `usage` and cost, input including cache reads and writes; Copilot's `--usage-output-file`, summed).
- **The studio window** at 1440 and 720 wide, as the person sees it, with two numbers from `fix1` on: blank frames (a frame whose page has no element in its body) out of all frames in each window, and whether the focus page's frame is at least half inside the canvas in the 720 window.
- **Craft** (`craft.ts`, from `craft1` on; also `node trials/craft.ts <url>...` on any address): for each page the designer's eye looks at, read at 1440: the largest text and how it is set against the body size, the type families shown, full-width bands with their own background, inline SVG drawings and pictures, keyframe animations in use, transitions, and whether a `prefers-reduced-motion` rule is there. The numbers come from a study of seven award-level sites (11 Dec 2026): largest text 5 to 10 times the body, set tight; two families; two or more bands; something drawn or filmed on each screen. They say what is there, never whether it is good, and are not a gate. Hover answers are not measured: a scripted pointer proved nothing on the seven sites.

At the end: `bascik --build` of the project succeeds or not (with its output when it fails), and for a rebuild the share of pixels that differ from the reference at 390, 768 and 1440 (a pixel differs when red, green and blue differ by more than 48 in sum; the canvas is the larger of the two images, white where one does not reach) and the page's outline (landmarks, headings and controls in order) against the reference's, as the longest run in common. Neither is a gate.

## What is not measured

- Whether the result is good design. Screenshots are there for a person to judge; the trial only counts defects the review can prove and code that is not idiomatic.
- Anything the review lists as not checked (states after interaction, dark scheme, keyboard order, grid wrapping, and the rest in its `notChecked`).
- Whether the agent's words are true. The report puts its answer next to the files and screenshots; reading them is the check.
- Variance. Each trial runs once per builder; one run says what happened, not how often. Run again to compare, and say how many runs a number comes from.
- Cost beyond what the CLIs report. Copilot's usage file may not have token counts for every model.

## Not in CI

Trials need agent CLIs, sign-ins and a model, so they never run in CI or in `yarn studio:e2e`. The pure parts (`idiom.ts`, `report.ts`) have unit tests in `yarn studio:unit`.
