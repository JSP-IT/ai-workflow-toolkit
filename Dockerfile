# syntax=docker/dockerfile:1

# The build stages run on the build machine: everything they make is plain JavaScript, so images for other processors
# need no emulation.

# 1. The web client.
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY shared ./shared
COPY client ./client
RUN npm run build

# 2. The packages that the server needs at run time.
FROM --platform=$BUILDPLATFORM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace=server --workspace=shared --no-audit --no-fund

# 3. The image. Node runs the TypeScript of the server as it is. Nothing is kept on the disk of the container: the data
# is in PostgreSQL.
FROM node:26-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8530 \
    CLIENT_DIR=/app/client/dist
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json LICENSE ./
COPY shared/package.json ./shared/
COPY shared/src ./shared/src
COPY server/package.json ./server/
COPY server/src ./server/src
COPY --from=build /app/client/dist ./client/dist
USER node
EXPOSE 8530
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD wget -qO- http://127.0.0.1:${PORT:-8530}/api/health || exit 1
CMD ["node", "server/src/index.ts"]
