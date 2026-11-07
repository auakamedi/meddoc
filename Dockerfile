FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN NODE_OPTIONS=--max-old-space-size=256 npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# public/admin is built locally and committed before deployment.
COPY . .

RUN mkdir -p /app/public/uploads /app/backups

EXPOSE 3000
CMD ["npm", "run", "start:web"]
