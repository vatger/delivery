# One image: NestJS backend that also serves the built frontend.
# docker run -p 8080:8080 -v delivery-data:/data --env-file backend/.env ghcr.io/frenkii/delivery

FROM node:20-alpine AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:20-alpine AS backend
WORKDIR /src/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npx nest build && npm prune --omit=dev

FROM node:20-alpine
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data STATIC_DIR=/app/frontend/dist
WORKDIR /app
# backend/dist/config resolves the seed config as ../../../docs/eddf.json
COPY docs/eddf.json docs/eddf.json
COPY --from=backend /src/backend/package.json backend/package.json
COPY --from=backend /src/backend/node_modules backend/node_modules
COPY --from=backend /src/backend/dist backend/dist
COPY --from=frontend /src/frontend/dist frontend/dist
RUN mkdir -p /data && chown node:node /data
USER node
# config versions and plugin token hashes; keep it on a volume
VOLUME /data
EXPOSE 8080
CMD ["node", "backend/dist/main.js"]
