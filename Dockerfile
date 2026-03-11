FROM node:20-bookworm-slim AS app-deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-bookworm-slim AS admin-build
WORKDIR /app/admin-panel
COPY admin-panel/package*.json ./
RUN npm ci
COPY admin-panel/ ./
RUN npm run build

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=app-deps /app/node_modules ./node_modules
COPY package*.json ./
COPY . .
COPY --from=admin-build /app/public/admin ./public/admin

RUN mkdir -p /app/public/uploads /app/backups

EXPOSE 3000
CMD ["npm", "run", "start:web"]
