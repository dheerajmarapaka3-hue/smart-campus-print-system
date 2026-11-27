FROM node:24-slim AS base

# Install LibreOffice + compatible metric fonts for exact Office -> PDF conversion in production
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    libreoffice-calc \
    libreoffice-impress \
    fonts-liberation \
    fonts-dejavu-core \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

FROM base AS build
COPY backend/package*.json ./backend/
RUN cd backend && npm ci
COPY backend ./backend
RUN cd backend && npm run build

COPY frontend/package*.json ./frontend/
RUN cd frontend && npm ci
COPY frontend ./frontend
RUN cd frontend && npm run build

FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /app/backend
COPY --from=build /app/backend/package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/backend/dist ./dist
COPY --from=build /app/frontend/dist ../frontend/dist

RUN mkdir -p /app/backend/data /app/backend/storage/private
EXPOSE 4000
CMD ["node", "dist/server.js"]

