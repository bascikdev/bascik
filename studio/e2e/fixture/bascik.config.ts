export default {
  // ../shared-components is a folder outside the project, as a component
  // folder shared by several sites is.
  directory: { components: ["src/components", "../shared-components"] },
  sourcePositions: false,
  security: { headers: { "x-frame-options": "DENY" } },
};

export const dev = {
  sourcePositions: false,
  security: { headers: { "x-content-type-options": "nosniff" } },
};
