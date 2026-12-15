# Build context: the repository root.
#   docker build -f apps/api/Dockerfile -t atp-api .
# Layers are ordered so that `npm ci` is cached until a package file changes,
# and only the API workspace's dependencies are installed (not the web app's).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=api --include-workspace-root --no-audit --no-fund
COPY apps/api apps/api
COPY data data
RUN npm run build --workspace=api
ENV NODE_ENV=production
# The app reads ../../data relative to its working directory (/app/data).
WORKDIR /app/apps/api
EXPOSE 3001
# Migrate, import the shared place data (idempotent), then serve.
CMD ["sh", "-c", "npm run prisma:migrate && node dist/places/importer/import-dataset.cli.js /app/data && node dist/main"]
