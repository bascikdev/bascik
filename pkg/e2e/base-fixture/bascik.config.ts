export default {
  base: "/sub/",
  // Per-lane output directory; see ../bascik.config.ts.
  directory: { out: process.env.BASCIK_E2E_OUT ?? "dist" },
  pipeline: { workers: false },
  // The opt-in name scoping lane: pkg/e2e itself keeps the default (off).
  scoping: { attributes: { name: true } },
  assets: { inlineStyles: ["src/css/inlined-global.css"] },
  // No CSS or script tool of its own: pkg/e2e's postcss and esbuild escape
  // `</style` and `</script` themselves, which would hide that Bascik does.
  minify: { identifiers: false },
};

export const server = {
  http: {
    port: Number(process.env.BASCIK_SERVER_PORT) || 9552,
    tls: { enabled: process.env.BASCIK_ENABLE_TLS === "true" },
  },
};
