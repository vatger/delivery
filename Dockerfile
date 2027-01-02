# One image: NestJS backend that also serves the built frontend.
# docker run -p 8080:8080 -v delivery-data:/data --env-file backend/.env ghcr.io/vatger/delivery

FROM node:24-alpine AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:24-alpine AS backend
WORKDIR /src/backend
# better-sqlite3 has musl prebuilds; the toolchain is the fallback when there is none for this Node/arch
RUN apk add --no-cache python3 make g++
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npx prisma generate && npx nest build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data STATIC_DIR=/app/frontend/dist
WORKDIR /app
COPY --from=backend /src/backend/package.json backend/package.json
COPY --from=backend /src/backend/node_modules backend/node_modules
COPY --from=backend /src/backend/dist backend/dist
# schema + migrations: the backend applies them with the prisma CLI at start
COPY --from=backend /src/backend/prisma backend/prisma
COPY --from=backend /src/backend/prisma.config.ts backend/prisma.config.ts
COPY --from=frontend /src/frontend/dist frontend/dist
# the prisma schema engine needs openssl
RUN apk add --no-cache openssl && mkdir -p /data && chown node:node /data
USER node
# delivery.db (configs, admins, plugin token hashes; older JSON files are imported once): keep it on a volume
VOLUME /data
EXPOSE 8080
CMD ["node", "backend/dist/main.js"]
