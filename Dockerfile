# The Imagery server and web app in one image. Debian trixie brings ffmpeg 7.1 and libheif 1.19 with
# its HEVC plugin, which decode the HEIC photos iPhones shoot; perl runs exiftool.

FROM node:24-trixie-slim AS deps
RUN npm install -g bun@1.4.4
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/edit/package.json packages/edit/
COPY packages/places/package.json packages/places/
COPY packages/takeout/package.json packages/takeout/
# Run under Node, not Bun, so better-sqlite3 fetches the binary built for this Node.
RUN bun install --frozen-lockfile

FROM deps AS build
COPY . .
RUN bun run build

FROM deps AS production-deps
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules && bun install --frozen-lockfile --production

FROM node:24-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg libheif-examples libheif-plugin-libde265 perl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=production-deps /app ./
COPY packages/contracts packages/contracts
COPY packages/edit packages/edit
COPY packages/places packages/places
COPY apps/server apps/server
COPY --from=build /app/apps/web/dist apps/web/dist
# The month's list of places, so a server names photos before its own first download. Without it
# (built offline), the server names them once it can reach the release.
RUN node -e "const b='https://github.com/porksphere/imagery/releases/download/places'; \
  fetch(b + '/places.json').then((r) => (r.ok ? r.json() : Promise.reject(r.status))) \
    .then((m) => fetch(b + '/' + m.file)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status))) \
    .then((a) => { require('fs').mkdirSync('apps/server/data', { recursive: true }); require('fs').writeFileSync('apps/server/data/places.tsv.gz', Buffer.from(a)) }) \
    .catch((e) => console.warn('no list of places built in:', e))"
# Which build this is (docs/RELEASES.md → Numbers), given by the workflow that builds it: an image
# has no history to count. Built by hand it says its base's version, marked as no build of it.
ARG IMAGERY_VERSION=
ARG IMAGERY_COMMIT=
ENV NODE_ENV=production \
    IMAGERY_LIBRARY=/library \
    IMAGERY_DATA=/data \
    IMAGERY_WEB_DIST=/app/apps/web/dist \
    IMAGERY_PORT=4100 \
    IMAGERY_VERSION=$IMAGERY_VERSION \
    IMAGERY_COMMIT=$IMAGERY_COMMIT
VOLUME ["/library", "/data"]
EXPOSE 4100
CMD ["node", "apps/server/src/main.ts"]
