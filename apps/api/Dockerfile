# Build context: the repository root (the shared data/ folder is imported at start).
#   docker build -f apps/api/Dockerfile -t atp-api .
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN npm ci --no-audit --no-fund
RUN npm run build --workspace=api
ENV NODE_ENV=production
EXPOSE 3001
# Migrate, import the shared place data (idempotent), then serve.
CMD ["sh", "-c", "npm run prisma:migrate --workspace=api && node apps/api/dist/places/importer/import-dataset.cli.js /app/data && node apps/api/dist/main"]
