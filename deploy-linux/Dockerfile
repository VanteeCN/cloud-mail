# syntax=docker/dockerfile:1
FROM node:24.23.0-bookworm-slim AS build
WORKDIR /src
RUN npm install -g pnpm@10.10.0
COPY deploy-linux/package.json deploy-linux/package-lock.json ./deploy-linux/
RUN npm ci --prefix deploy-linux
COPY mail-worker/package.json mail-worker/pnpm-lock.yaml ./mail-worker/
RUN pnpm --dir mail-worker install --prod --frozen-lockfile
COPY mail-vue/package.json mail-vue/pnpm-lock.yaml mail-vue/pnpm-workspace.yaml ./mail-vue/
RUN pnpm --dir mail-vue install --frozen-lockfile
COPY mail-worker/src/ ./mail-worker/src/
COPY mail-vue/index.html mail-vue/.env.release mail-vue/vite.config.js ./mail-vue/
COPY mail-vue/src/ ./mail-vue/src/
COPY mail-vue/public/ ./mail-vue/public/
COPY doc/migrations/ ./doc/migrations/
COPY deploy-linux/build-worker.mjs deploy-linux/worker.mjs deploy-linux/vite.config.mjs ./deploy-linux/
RUN npm --prefix deploy-linux run build \
    && pnpm --dir mail-vue run build --config ../deploy-linux/vite.config.mjs \
    && npm prune --prefix deploy-linux --omit=dev

FROM node:24.23.0-bookworm-slim
RUN apt-get update \
    && echo 'postfix postfix/main_mailer_type select Internet Site' | debconf-set-selections \
    && echo 'postfix postfix/mailname string localhost.localdomain' | debconf-set-selections \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends postfix ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0755 /tls \
    && install -d -m 0700 -o node -g node /data
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/deploy-linux/node_modules ./node_modules
COPY --from=build /src/deploy-linux/dist/worker.mjs ./dist/worker.mjs
COPY --from=build /src/mail-worker/dist/ ./dist/web/
COPY deploy-linux/config.mjs deploy-linux/ingress.mjs deploy-linux/postfix-config.mjs deploy-linux/providers.mjs deploy-linux/runtime.mjs deploy-linux/server.mjs ./
COPY --chmod=755 deploy-linux/start.sh /usr/local/bin/cloud-mail
EXPOSE 25 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/cloud-mail"]
