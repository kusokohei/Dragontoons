# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY server.js ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/.cache && chown -R node:node /app/.cache

ENV PORT=7000
EXPOSE 7000
USER node
ENTRYPOINT ["node", "server.js"]
