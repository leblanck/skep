# ── Build stage ───────────────────────────────────────────────
FROM node:20-alpine AS build

WORKDIR /app

# Copy dependency files first so Docker can cache this layer.
# If you only change app code (not package.json), npm install
# won't re-run on the next build — saves a lot of time.
COPY package*.json ./
RUN npm install --production

# ── Runtime stage ──────────────────────────────────────────────
FROM node:20-alpine

WORKDIR /app

# Create a non-root user to run the app — good security practice
RUN addgroup -S skep && adduser -S skep -G skep

# Copy installed modules from build stage and app source
COPY --from=build /app/node_modules ./node_modules
COPY . .

# The sessions directory is where session-file-store will write
# token data. We declare it here so Docker knows it's mountable
# as a volume for persistence across container restarts.
RUN mkdir -p /app/sessions && chown -R skep:skep /app

USER skep

EXPOSE 3000

CMD ["node", "server.js"]