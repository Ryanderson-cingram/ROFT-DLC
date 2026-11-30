# syntax=docker/dockerfile:1
# 从仓库根目录构建：docker build -f apps/server/Dockerfile -t roft-server .
# Railway / Render / Fly.io 部署时指定 Dockerfile Path = apps/server/Dockerfile

FROM node:24-alpine AS base
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787

RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

# 1. 仅先拷贝 manifest 与锁文件以利用层缓存
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY packages/engine/package.json packages/engine/
COPY packages/bot/package.json packages/bot/
COPY packages/protocol/package.json packages/protocol/
COPY packages/stats/package.json packages/stats/

RUN pnpm install --frozen-lockfile --prod --filter @roft/server...

# 2. 拷贝运行时源码（Node 24 原生支持 TypeScript strip-types）
COPY packages/engine packages/engine
COPY packages/bot packages/bot
COPY packages/protocol packages/protocol
COPY packages/stats packages/stats
COPY apps/server apps/server

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/src/index.ts"]
