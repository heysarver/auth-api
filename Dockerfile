# Production Dockerfile for Auth API
# Multi-stage build for optimized final image size

# Stage 1: Build
# Pinned patch release. A floating major (24-alpine) lets two builds of the
# same commit ship different runtimes, which breaks reproducible images and
# makes a runtime regression impossible to bisect.
#
# Digest pinning was considered and deliberately not adopted (SAR-1569, after
# PRs #177/#178): the tag pin is the level of reproducibility this repository
# maintains, and #182 landed it at the same patch CI runs. A digest would pin
# harder but also freeze security updates behind a manual bump nobody owns.
ARG NODE_VERSION=24.22.2-alpine
FROM node:${NODE_VERSION} AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies (including devDependencies for build)
RUN npm ci

# Copy source code
COPY . .

# Build TypeScript
RUN npm run build

# Stage 2: Production
FROM node:${NODE_VERSION} AS production

# OCI metadata. org.opencontainers.image.source links the GHCR package to this
# repository, which is what lets the publish workflow push to it. The publish
# workflow adds version, revision and created labels; these stay correct for a
# local build too.
LABEL org.opencontainers.image.source="https://github.com/heysarver/auth-api" \
      org.opencontainers.image.title="auth-api" \
      org.opencontainers.image.description="Authentication API built on Express and better-auth" \
      org.opencontainers.image.licenses="MIT"

# Production default for a standalone container. A chart may also set it.
ENV NODE_ENV=production

# Create non-root user for security
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --omit=dev && \
    npm cache clean --force

# Copy built application from builder stage
COPY --from=builder --chown=nodejs:nodejs /app/dist ./dist

# Switch to non-root user
USER nodejs

# Expose API port
EXPOSE 3002

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD node -e "require('http').get('http://localhost:3002/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

# Node remains PID 1 and receives Kubernetes SIGTERM directly. The service
# registers SIGTERM handlers for telemetry, Redis, and database cleanup.
STOPSIGNAL SIGTERM

# Start production server with OTEL instrumentation
CMD ["node", "--import", "./dist/instrumentation.js", "dist/index.js"]
