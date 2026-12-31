# Bascik Studio in a container, built from this repository (the studio needs
# the workspace's @bascik/bascik). From the repository's root:
#
#   docker build -f studio/Dockerfile -t bascik-studio .
#   docker run --rm -p 4800:4800 -p 4801:4801 \
#     -v "$PWD/my-site:/project" bascik-studio /project
#
# The project folder is the only state: mount it, and keep it (pages,
# components, studio.json, and .bascik/studio with the last reviews).
# See studio/README.md, "Host it yourself".
FROM node:26-bookworm-slim

WORKDIR /repo
# Node 25 and later ship without Corepack, which reads the Yarn version from
# package.json.
RUN npm install --global corepack && corepack enable
COPY . .
# Only the studio's and Bascik's dependencies, then Bascik's build.
RUN yarn workspaces focus @bascik/studio @bascik/bascik \
  && yarn pkg:build \
  && yarn cache clean --all
# review_page's Chromium (the version playwright-core names) and the system
# libraries it needs, in a folder every user can read.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx --prefix studio playwright-core install-deps chromium \
  && npx --prefix studio playwright-core install chromium \
  && rm -rf /var/lib/apt/lists/*
# A mounted project without node_modules of its own finds Bascik (its config
# imports @bascik/bascik/config) here, the root of every path's lookup.
RUN ln -s /repo/node_modules /node_modules
# The studio's own app is a Bascik project its dev server builds into
# (dist, .bascik), as the user the studio runs as.
RUN chown -R node:node /repo/studio/app

# Listen on every interface inside the container. Not local mode: a request
# with no Origin header (a program) may change the project only through an
# auth hook (--auth). Browsers at http://localhost:4800 on the host work.
ENV BASCIK_STUDIO_HOST=0.0.0.0
EXPOSE 4800 4801
USER node
ENTRYPOINT ["node", "/repo/studio/src/cli.ts"]
CMD ["/project"]
