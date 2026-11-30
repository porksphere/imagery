# The Imagery server and web app in one image. Debian trixie brings ffmpeg 7.1 and libheif 1.19 with
# its HEVC plugin, which decode the HEIC photos iPhones shoot; perl runs exiftool.

FROM node:24-trixie-slim AS deps
RUN npm install -g bun@1.4.4
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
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
COPY apps/server apps/server
COPY --from=build /app/apps/web/dist apps/web/dist
ENV NODE_ENV=production \
    IMAGERY_LIBRARY=/library \
    IMAGERY_DATA=/data \
    IMAGERY_WEB_DIST=/app/apps/web/dist \
    IMAGERY_PORT=4100
VOLUME ["/library", "/data"]
EXPOSE 4100
CMD ["node", "apps/server/src/main.ts"]
