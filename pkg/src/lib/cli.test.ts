import { describe, it, expect } from "vitest";
import {
  resolveCliAction,
  filterNodeArgs,
  CLI_FLAGS,
  CLI_USAGE,
} from "./cli.ts";
import { LOG_LEVELS } from "./config.ts";

describe("cli helper tests", () => {
  describe("filterNodeArgs", () => {
    it("should keep standard bascik flags", () => {
      expect(filterNodeArgs(["--build"])).toEqual(["--build"]);
      expect(filterNodeArgs(["--server"])).toEqual(["--server"]);
      expect(filterNodeArgs(["--check"])).toEqual(["--check"]);
      expect(filterNodeArgs(["--fix"])).toEqual(["--fix"]);
    });

    it("resolves --check --fix to the check action with the fix flag", () => {
      const fixDecision = resolveCliAction(["--check", "--fix"]);
      expect(fixDecision.action).toBe("check");
      expect(fixDecision.flags.fix).toBe(true);
    });

    it("resolves --check --typescript, and rejects --typescript without --check or misspelled", () => {
      const decision = resolveCliAction(["--check", "--typescript"]);
      expect(decision.action).toBe("check");
      expect(decision.flags.typescript).toBe(true);
      expect(resolveCliAction(["--check"]).flags.typescript).toBeUndefined();
      for (const args of [["--typescript"], ["--build", "--typescript"]]) {
        const wrong = resolveCliAction(args);
        expect(wrong.action).toBe("error");
        expect(wrong.errorMessage).toBe(
          "Error: --typescript only applies to --check.",
        );
      }
      const typo = resolveCliAction(["--check", "--typscript"]);
      expect(typo.action).toBe("error");
      expect(typo.errorMessage).toContain('Did you mean "--typescript"');
    });

    it("rejects --lint and bare lint without suggesting anything: it is not an alias for --check", () => {
      for (const args of [["--lint"], ["lint"]]) {
        const decision = resolveCliAction(args);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).not.toContain("Did you mean");
      }
    });

    it("should filter out node profiling flags", () => {
      const args = [
        "--prof",
        "--logfile=/path/to/log.log",
        "--print-opt-source",
        "--build",
      ];
      expect(filterNodeArgs(args)).toEqual(["--build"]);
    });

    it("should filter out node pre-require/loader flags and their values", () => {
      const args = [
        "-r",
        "some-preload-module.js",
        "--require",
        "other-module.js",
        "--import",
        "tsx",
        "--server",
      ];
      expect(filterNodeArgs(args)).toEqual(["--server"]);
    });

    it("should filter out Node diagnostic and experimental flags", () => {
      const args = [
        "--experimental-strip-types",
        "--heapprofile",
        "--heapprofile=my.heapprofile",
        "--cpuprof",
        "--cpuprof=my.cpuprof",
        "--inspect",
        "--inspect-brk",
        "--inspect=127.0.0.1:9229",
        "--conditions=react-server",
        "--check",
      ];
      expect(filterNodeArgs(args)).toEqual(["--check"]);
    });
  });

  describe("resolveCliAction", () => {
    it("should successfully resolve standard commands when profiling flags are present", () => {
      const args = [
        "--prof",
        "--logfile=/Users/collin/github/bascik/docs/%p-v8.log",
        "--print-opt-source",
        "-r",
        "/Users/collin/github/bascik/node_modules/0x/lib/preload.js",
        "--build",
      ];
      const decision = resolveCliAction(args);
      expect(decision.action).toBe("build");
    });

    it("should still report unknown bascik flags, with a near-match suggestion", () => {
      const args = ["--builds"];
      const decision = resolveCliAction(args);
      expect(decision.action).toBe("error");
      expect(decision.unknownFlags).toContain("--builds");
      expect(decision.errorMessage).toContain("--builds");
      expect(decision.errorMessage).toContain('Did you mean "--build"?');
    });

    it("suggests --server for a near-miss flag", () => {
      // Regression anchor for the parser/config desync: config used to derive
      // its mode from its own argv scan, so a spelling the CLI rejected could
      // still flip the config. One parser now drives both, and an unknown
      // near-match flag gets a suggestion from the generic machinery.
      const decision = resolveCliAction(["--serverr"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--serverr");
      expect(decision.errorMessage).toContain('Did you mean "--server"?');
    });

    it("should recognize --site-url and --env-file in both forms", () => {
      expect(
        resolveCliAction(["--build", "--site-url", "https://example.com"])
          .action,
      ).toBe("build");
      expect(
        resolveCliAction(["--build", "--site-url=https://example.com"]).action,
      ).toBe("build");
      expect(
        resolveCliAction(["--build", "--env-file", ".env.staging"]).action,
      ).toBe("build");
      expect(
        resolveCliAction(["--build", "--env-file=.env.staging"]).action,
      ).toBe("build");
    });

    it("parses --site-url and --env-file values into flags", () => {
      const spaced = resolveCliAction([
        "--build",
        "--site-url",
        "https://example.com",
        "--env-file",
        ".env.staging",
      ]);
      expect(spaced.flags.siteUrl).toBe("https://example.com");
      expect(spaced.flags.envFiles).toEqual([".env.staging"]);

      const inline = resolveCliAction([
        "--build",
        "--site-url=https://example.com",
        "--env-file=.env.staging",
      ]);
      expect(inline.flags.siteUrl).toBe("https://example.com");
      expect(inline.flags.envFiles).toEqual([".env.staging"]);
    });

    it("should recognize repeated --env-file flags", () => {
      const decision = resolveCliAction([
        "--build",
        "--env-file=.env.a",
        "--env-file=.env.b",
      ]);
      expect(decision.action).toBe("build");
      expect(decision.flags.envFiles).toEqual([".env.a", ".env.b"]);
    });
  });

  describe("--graph", () => {
    it("resolves --graph --json to the graph action", () => {
      const decision = resolveCliAction(["--graph", "--json"]);
      expect(decision.action).toBe("graph");
      expect(decision.flags.json).toBe(true);
      expect(resolveCliAction(["--json", "--graph"]).action).toBe("graph");
    });

    it("rejects --graph without --json: there is no human listing", () => {
      const decision = resolveCliAction(["--graph"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toBe(
        "Error: --graph prints one JSON document and needs --json: `bascik --graph --json`.",
      );
    });

    it("rejects --graph with another mode, naming it", () => {
      for (const other of ["--build", "--server", "--check"]) {
        const decision = resolveCliAction(["--graph", "--json", other]);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).toBe(
          `Error: --graph cannot be combined with ${other}. Run \`bascik --graph --json\` on its own.`,
        );
      }
    });

    it("rejects the --check-only flags with --graph", () => {
      for (const flag of ["--strict", "--fix", "--typescript"]) {
        const decision = resolveCliAction(["--graph", "--json", flag]);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).toContain(
          `${flag} only applies to --check`,
        );
      }
    });

    it("still rejects --json with a mode it does not apply to", () => {
      const decision = resolveCliAction(["--build", "--json"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toBe(
        "Error: --json only applies to --check and --graph.",
      );
    });

    it("rejects --port and --host with --graph: it starts no server", () => {
      for (const [flag, value] of [
        ["--port", "4000"],
        ["--host", "localhost"],
      ]) {
        const decision = resolveCliAction(["--graph", "--json", flag, value]);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).toContain(
          `${flag} does not apply to --graph: it starts no server.`,
        );
      }
    });

    it("suggests --graph for a typo", () => {
      expect(resolveCliAction(["--grap", "--json"]).errorMessage).toContain(
        'Did you mean "--graph"',
      );
    });
  });

  describe("conflicting flags", () => {
    it("rejects --build --server, naming both flags", () => {
      const decision = resolveCliAction(["--build", "--server"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--build");
      expect(decision.errorMessage).toContain("--server");
    });

    it("rejects --server --build regardless of order", () => {
      const decision = resolveCliAction(["--server", "--build"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--build");
      expect(decision.errorMessage).toContain("--server");
    });
  });

  describe("positional validation", () => {
    it("rejects 'bascik build' (no dashes) with a --build suggestion", () => {
      const decision = resolveCliAction(["build"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain('"build"');
      expect(decision.errorMessage).toContain('Did you mean "--build"?');
    });

    it("rejects a misspelled positional with a near-match suggestion", () => {
      const decision = resolveCliAction(["buld"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain('"buld"');
      expect(decision.errorMessage).toContain('Did you mean "--build"?');
    });

    it("rejects an unexpected argument to a flag that takes none", () => {
      const decision = resolveCliAction(["--check", "somefile.html"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain('"somefile.html"');
    });

    it("rejects extra positionals after init", () => {
      const decision = resolveCliAction(["init", "extra"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain('"extra"');
    });
  });

  describe("--flag=value forms", () => {
    const cases: {
      flag: string;
      value: string;
      read: (d: ReturnType<typeof resolveCliAction>) => unknown;
    }[] = [
      {
        flag: "--config",
        value: "./conf/bascik.config.js",
        read: (d) => d.flags.config,
      },
      { flag: "--port", value: "4321", read: (d) => d.flags.port },
      { flag: "--host", value: "0.0.0.0", read: (d) => d.flags.host },
      { flag: "--log-level", value: "debug", read: (d) => d.flags.logLevel },
      {
        flag: "--site-url",
        value: "https://example.com",
        read: (d) => d.flags.siteUrl,
      },
      {
        flag: "--env-file",
        value: ".env.staging",
        read: (d) => d.flags.envFiles[0],
      },
      { flag: "--log", value: "./out.log", read: (d) => d.flags.log },
    ];

    for (const { flag, value, read } of cases) {
      it(`${flag} accepts "--flag value" and "--flag=value" identically`, () => {
        const spaced = resolveCliAction(["--build", flag, value]);
        const inline = resolveCliAction(["--build", `${flag}=${value}`]);
        expect(spaced.action).toBe("build");
        expect(inline.action).toBe("build");
        expect(read(spaced)).toEqual(read(inline));
      });
    }

    it("rejects a value on a boolean flag", () => {
      const decision = resolveCliAction(["--build=yes"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--build");
    });
  });

  describe("duplicate flags", () => {
    it("treats a repeated boolean flag as a no-op", () => {
      expect(resolveCliAction(["--build", "--build"]).action).toBe("build");
    });

    it("lets the last occurrence win for value flags", () => {
      const decision = resolveCliAction([
        "--build",
        "--port",
        "1111",
        "--port",
        "2222",
      ]);
      expect(decision.action).toBe("build");
      expect(decision.flags.port).toBe(2222);
    });
  });

  describe("node flag resilience", () => {
    it("does not hard-fail on an unrecognized leading node flag", () => {
      expect(
        resolveCliAction(["--max-old-space-size=4096", "--build"]).action,
      ).toBe("build");
      expect(
        resolveCliAction(["--enable-source-maps", "--server"]).action,
      ).toBe("server");
    });

    it("reports a leading Node option it ignores, so the caller can warn", () => {
      expect(
        resolveCliAction(["--max-old-space-size=4096", "--build"])
          .ignoredNodeFlags,
      ).toEqual(["--max-old-space-size=4096"]);
      expect(resolveCliAction(["--build"]).ignoredNodeFlags).toBeUndefined();
    });

    // F101: a typo placed before the first bascik flag used to be dropped as
    // if it were a Node flag, so `bascik --quite --check` ran at full
    // verbosity without a word.
    it.each([
      [["--quite", "--check"], "--quiet"],
      [["--quite=1", "--build"], undefined],
      [["--dry", "--build"], undefined],
      [["-x", "--server"], undefined],
    ])("rejects the leading typo in %j", (args, hint) => {
      const decision = resolveCliAction(args as string[]);
      expect(decision.action).toBe("error");
      expect(decision.unknownFlags).toEqual([(args as string[])[0]]);
      if (hint) expect(decision.errorMessage).toContain(`"${hint}"`);
    });

    it("still rejects unknown flags once a bascik flag is present", () => {
      const decision = resolveCliAction(["--build", "--bogus"]);
      expect(decision.action).toBe("error");
      expect(decision.unknownFlags).toContain("--bogus");
    });
  });

  describe("value validation", () => {
    it("rejects a non-integer --port", () => {
      const decision = resolveCliAction(["--build", "--port", "abc"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--port");
      expect(decision.errorMessage).toContain('"abc"');
    });

    it("rejects an out-of-range --port", () => {
      const decision = resolveCliAction(["--build", "--port=70000"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--port");
    });

    // F100: --host used to reach server.listen unchecked, which failed with
    // Node's "getaddrinfo ENOTFOUND http://0.0.0.0" and no hint at the flag.
    it.each(["http://0.0.0.0", "localhost/", "my host", "[::1]", "a\\b"])(
      "rejects --host %s with the http.hostname rule",
      (value) => {
        for (const args of [
          ["--server", "--host", value],
          ["--server", `--host=${value}`],
        ]) {
          const decision = resolveCliAction(args);
          expect(decision.action).toBe("error");
          expect(decision.errorMessage).toContain("--host");
          expect(decision.errorMessage).toContain(JSON.stringify(value));
          expect(decision.errorMessage).toContain("not a URL or path");
        }
      },
    );

    // The F100 scenario itself: a host:port reached server.listen as
    // getaddrinfo ENOTFOUND localhost:3000.
    it.each(["localhost:3000", "0.0.0.0:8080", "localhost:"])(
      "rejects --host %s and says to pass the port with --port",
      (value) => {
        for (const args of [
          ["--server", "--host", value],
          ["--server", `--host=${value}`],
        ]) {
          const decision = resolveCliAction(args);
          expect(decision.action).toBe("error");
          expect(decision.errorMessage).toContain("--host");
          expect(decision.errorMessage).toContain(JSON.stringify(value));
          expect(decision.errorMessage).toContain("without a port");
          expect(decision.errorMessage).toContain("--port");
        }
      },
    );

    it.each([
      "localhost",
      "0.0.0.0",
      "::1",
      "::",
      "fe80::1",
      "fe80::1%en0",
      "::ffff:127.0.0.1",
      "example.com",
      "my-box.local",
    ])("accepts --host %s", (value) => {
      const decision = resolveCliAction(["--server", "--host", value]);
      expect(decision.action).toBe("server");
      expect(decision.flags.host).toBe(value);
    });

    it("tells --host [::1] to drop the brackets", () => {
      const decision = resolveCliAction(["--server", "--host", "[::1]"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain(
        'write an IPv6 address without brackets, like "::1"',
      );
    });

    it("rejects an unknown --log-level", () => {
      const decision = resolveCliAction(["--build", "--log-level", "bogus"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--log-level");
      expect(decision.errorMessage).toContain('"bogus"');
    });

    it("accepts every level the config knows about (drift guard)", () => {
      for (const level of LOG_LEVELS) {
        const decision = resolveCliAction(["--build", "--log-level", level]);
        expect(decision.action).toBe("build");
        expect(decision.flags.logLevel).toBe(level);
      }
    });

    it("errors when a value flag is missing its value", () => {
      const decision = resolveCliAction(["--build", "--config"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--config");
      expect(decision.errorMessage).toContain("requires a value");
    });
  });

  describe("new flags", () => {
    it("parses --port, --host, and --log-level", () => {
      const decision = resolveCliAction([
        "--server",
        "--port",
        "4321",
        "--host",
        "0.0.0.0",
        "--log-level",
        "warn",
      ]);
      expect(decision.action).toBe("server");
      expect(decision.flags.port).toBe(4321);
      expect(decision.flags.host).toBe("0.0.0.0");
      expect(decision.flags.logLevel).toBe("warn");
    });

    it("parses --strict and --json flags with --check", () => {
      const decision = resolveCliAction(["--check", "--strict", "--json"]);
      expect(decision.action).toBe("check");
      expect(decision.flags.strict).toBe(true);
      expect(decision.flags.json).toBe(true);
    });

    it("rejects --strict without --check", () => {
      const decision = resolveCliAction(["--build", "--strict"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain(
        "--strict only applies to --check",
      );
    });

    it("rejects --json without --check", () => {
      const decision = resolveCliAction(["--build", "--json"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--json");
      expect(decision.errorMessage).toContain("--check");
    });

    it("parses --target flag with any non-empty value during build", () => {
      const customDecision = resolveCliAction([
        "--build",
        "--target",
        "@acme/adapter-foo",
      ]);
      expect(customDecision.action).toBe("build");
      expect(customDecision.flags.target).toBe("@acme/adapter-foo");

      const localDecision = resolveCliAction([
        "--build",
        "--target=./my-adapter.ts",
      ]);
      expect(localDecision.action).toBe("build");
      expect(localDecision.flags.target).toBe("./my-adapter.ts");
    });

    it("starts adapter development for --target without --build", () => {
      const decision = resolveCliAction(["--target", "cloudflare-pages"]);
      expect(decision.action).toBe("dev");
      expect(decision.flags.target).toBe("cloudflare-pages");
    });

    it.each(["--server", "--check"])("rejects --target with %s", (mode) => {
      expect(resolveCliAction([mode, "--target", "netlify"]).action).toBe(
        "error",
      );
    });

    it("rejects --target with --only", () => {
      const decision = resolveCliAction([
        "--build",
        "--target",
        "cloudflare-pages",
        "--only",
        "index.html",
      ]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--target");
      expect(decision.errorMessage).toContain("--only");
    });
  });

  describe("--quiet and -q", () => {
    it.each(["--quiet", "-q"])(
      "%s selects the warn level on every run mode",
      (flag) => {
        expect(resolveCliAction([flag])).toMatchObject({
          action: "dev",
          flags: { logLevel: "warn" },
        });
        expect(resolveCliAction(["--build", flag])).toMatchObject({
          action: "build",
          flags: { logLevel: "warn" },
        });
        expect(resolveCliAction(["--server", flag])).toMatchObject({
          action: "server",
          flags: { logLevel: "warn" },
        });
      },
    );

    it("can come before or after the mode flag", () => {
      expect(resolveCliAction(["-q", "--build"]).flags.logLevel).toBe("warn");
    });

    it("rejects --quiet together with --log-level, naming both, instead of letting one win", () => {
      for (const args of [
        ["--quiet", "--log-level", "debug"],
        ["--log-level=debug", "-q"],
      ]) {
        const decision = resolveCliAction(args);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).toContain("--quiet");
        expect(decision.errorMessage).toContain("--log-level");
      }
    });

    it("does not take a value", () => {
      const decision = resolveCliAction(["--quiet=yes"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("does not take a value");
    });

    it("leaves the level unset when it is not passed, so the config and BASCIK_LOG_LEVEL decide", () => {
      expect(resolveCliAction(["--build"]).flags.logLevel).toBeUndefined();
    });
  });

  describe("--allowed-hosts", () => {
    it("parses a comma-separated list in both forms", () => {
      for (const args of [
        ["--allowed-hosts", "local, preview.example.test"],
        ["--allowed-hosts=local,preview.example.test"],
        ["--server", "--allowed-hosts", "*"],
      ]) {
        const decision = resolveCliAction(args);
        expect(decision.action, args.join(" ")).not.toBe("error");
        expect(decision.flags.allowedHosts!.length).toBeGreaterThan(0);
      }
      expect(
        resolveCliAction(["--allowed-hosts", "local, preview.example.test"])
          .flags.allowedHosts,
      ).toEqual(["local", "preview.example.test"]);
    });

    it.each([
      ["https://preview.example.test", "https://preview.example.test"],
      ["local,preview.example.test:8080", "preview.example.test:8080"],
    ])("rejects %s, naming the bad entry", (value, bad) => {
      const decision = resolveCliAction(["--allowed-hosts", value]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--allowed-hosts");
      expect(decision.errorMessage).toContain(JSON.stringify(bad));
    });

    it("rejects a list with no hosts", () => {
      const decision = resolveCliAction(["--allowed-hosts", " , "]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("at least one hostname");
    });

    it.each([["--build"], ["--check"]])(
      "only applies to the dev server and --server, not %s",
      (mode) => {
        const decision = resolveCliAction([mode, "--allowed-hosts", "local"]);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).toBe(
          "Error: --allowed-hosts only applies to the dev server and --server.",
        );
      },
    );
  });

  describe("--no-pin", () => {
    it("is accepted by the dev server", () => {
      expect(resolveCliAction(["--no-pin"])).toMatchObject({
        action: "dev",
        flags: { noPin: true },
      });
    });

    it("is off unless passed", () => {
      expect(resolveCliAction([]).flags.noPin).toBeUndefined();
    });

    it.each([["--build"], ["--server"], ["--check"]])(
      "is rejected with %s, where nothing is pinned",
      (mode) => {
        const decision = resolveCliAction([mode, "--no-pin"]);
        expect(decision.action).toBe("error");
        expect(decision.errorMessage).toContain(
          "--no-pin only applies to the dev server",
        );
      },
    );

    it("is suggested for a near miss", () => {
      expect(resolveCliAction(["--build", "--nopin"]).errorMessage).toContain(
        'Did you mean "--no-pin"?',
      );
    });
  });

  describe("--events", () => {
    it("takes a path for the dev server and --build", () => {
      expect(resolveCliAction(["--events", "events.ndjson"]).flags.events).toBe(
        "events.ndjson",
      );
      const build = resolveCliAction(["--build", "--events=out.ndjson"]);
      expect(build.action).toBe("build");
      expect(build.flags.events).toBe("out.ndjson");
    });

    it("takes - (stdout) in both forms, the one value that starts with a dash", () => {
      expect(resolveCliAction(["--events", "-"]).flags.events).toBe("-");
      expect(resolveCliAction(["--build", "--events=-"]).flags.events).toBe(
        "-",
      );
      expect(resolveCliAction(["--events", "-", "--build"]).action).toBe(
        "build",
      );
    });

    it("refuses a missing value, also when the next token is another flag", () => {
      expect(resolveCliAction(["--build", "--events"]).errorMessage).toBe(
        "Error: --events requires a value.",
      );
      expect(resolveCliAction(["--events", "--build"]).errorMessage).toBe(
        "Error: --events requires a value.",
      );
      expect(resolveCliAction(["--events="]).errorMessage).toBe(
        "Error: --events requires a value.",
      );
    });

    it("is refused where no events are written", () => {
      for (const args of [
        ["--server", "--events", "e.ndjson"],
        ["--check", "--events", "e.ndjson"],
      ])
        expect(resolveCliAction(args).errorMessage).toBe(
          "Error: --events only applies to the dev server and --build.",
        );
      expect(
        resolveCliAction(["--target", "cloudflare", "--events", "e.ndjson"])
          .errorMessage,
      ).toBe(
        "Error: --events does not apply to adapter dev mode (--target without --build).",
      );
      expect(
        resolveCliAction(["--build", "--target", "cloudflare", "--events", "-"])
          .action,
      ).toBe("build");
    });

    it("suggests itself for a typo", () => {
      expect(resolveCliAction(["--event", "x"]).errorMessage).toContain(
        'Did you mean "--events"?',
      );
    });
  });

  describe("--log gating", () => {
    it("resolves the default log path for a bare --log", () => {
      const decision = resolveCliAction(["--build", "--log"]);
      expect(decision.flags.log).toBe(".bascik/build.log");
    });

    it("rejects --log without --build", () => {
      const devDecision = resolveCliAction(["--log", "x.log"]);
      expect(devDecision.action).toBe("error");
      expect(devDecision.errorMessage).toContain("--log");
      expect(devDecision.errorMessage).toContain("--build");

      const serverDecision = resolveCliAction(["--server", "--log"]);
      expect(serverDecision.action).toBe("error");
      expect(serverDecision.errorMessage).toContain("--log");
    });
  });

  describe("add subcommand", () => {
    it("parses bascik add with package target and flags", () => {
      const decision = resolveCliAction([
        "add",
        "@acme/ui",
        "--force",
        "--yes",
        "--dry-run",
      ]);
      expect(decision.action).toBe("add");
      expect(decision.flags.addTargets).toEqual(["@acme/ui"]);
      expect(decision.flags.force).toBe(true);
      expect(decision.flags.yes).toBe(true);
      expect(decision.flags.dryRun).toBe(true);
    });

    it("parses bascik add with multiple targets", () => {
      const decision = resolveCliAction([
        "add",
        "@acme/ui/card",
        "@acme/ui/button",
      ]);
      expect(decision.action).toBe("add");
      expect(decision.flags.addTargets).toEqual([
        "@acme/ui/card",
        "@acme/ui/button",
      ]);
    });

    it("rejects bascik add without targets", () => {
      const decision = resolveCliAction(["add"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain(
        "`bascik add` expects at least one package or component target",
      );
    });

    it("rejects --force without add", () => {
      const decision = resolveCliAction(["--build", "--force"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--force only applies to add");
    });

    it("rejects --dry-run without add", () => {
      const decision = resolveCliAction(["--build", "--dry-run"]);
      expect(decision.action).toBe("error");
      expect(decision.errorMessage).toContain("--dry-run only applies to add");
    });
  });
});

describe("init and the agent skills", () => {
  it("passes -y and --no-skills to init", () => {
    const decision = resolveCliAction(["init", "-y", "--no-skills"]);
    expect(decision.action).toBe("init");
    expect(decision.flags.yes).toBe(true);
    expect(decision.flags.noSkills).toBe(true);
  });

  it("leaves both unset for a bare init, so init asks", () => {
    const { flags } = resolveCliAction(["init"]);
    expect(flags.yes).toBeUndefined();
    expect(flags.noSkills).toBeUndefined();
  });

  it("misuse: --no-skills outside init is refused, naming init", () => {
    for (const args of [
      ["--no-skills"],
      ["--build", "--no-skills"],
      ["add", "@acme/ui", "--no-skills"],
    ]) {
      const decision = resolveCliAction(args);
      expect(decision.action, args.join(" ")).toBe("error");
      expect(decision.errorMessage).toBe(
        "Error: --no-skills only applies to init.",
      );
    }
  });

  it("misuse: --yes outside add and init names both", () => {
    expect(resolveCliAction(["--build", "--yes"]).errorMessage).toBe(
      "Error: --yes only applies to add and init.",
    );
  });

  it("misuse: a typo'd --no-skill is refused with the flag it meant", () => {
    const decision = resolveCliAction(["init", "--no-skill"]);
    expect(decision.action).toBe("error");
    expect(decision.errorMessage).toContain('Did you mean "--no-skills"?');
  });
});

describe("CLI_USAGE", () => {
  // Every flag the parser accepts must be discoverable from --help.
  it.each([...CLI_FLAGS])("documents %s", (flag) => {
    const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
    expect(CLI_USAGE).toMatch(
      new RegExp(`(?:^|[\\s,])${escapedFlag}(?![\\w-])`, "m"),
    );
  });
});
