# The image of the server: the server, what it needs at run time, and the built pages.
# The two stages before the last run on the processor of the machine that builds: nothing in them
# depends on the one the image is for, since no package has a native module.

FROM --platform=$BUILDPLATFORM node:24-alpine AS pages
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY contract contract
COPY server server
COPY web web
RUN npm run build

# All that the image gets, collected in one place.
FROM --platform=$BUILDPLATFORM node:24-alpine AS files
WORKDIR /out/app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && rm package-lock.json
COPY contract contract
COPY server server
COPY --from=pages /build/dist dist
# Readable for everybody, whatever the rights of the files in the checkout are.
RUN chmod -R a+rX /out/app && mkdir /out/data

FROM node:24-alpine
LABEL org.opencontainers.image.source="https://github.com/ihudak/shipwright-watchbill" \
      org.opencontainers.image.description="Which Claude Code sessions run on which machine, and which one needs you" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production
COPY --from=files /out/app /app
# The one folder that the server writes to. A new volume takes its owner from it.
COPY --from=files --chown=node:node /out/data /data
WORKDIR /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8080}/api/v1/start" || exit 1
CMD ["node", "server/main.ts"]
