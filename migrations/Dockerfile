# Liquibase Migration Image for Auth API
# This image contains only the migration files and runs Liquibase update

FROM liquibase/liquibase:4.30-alpine

# Liquibase includes the PostgreSQL JDBC driver used by the entrypoint for
# readiness checks, schema creation, and migrations. Avoid an extra apk fetch
# so this image remains deterministic when Alpine mirrors are unavailable.
USER liquibase

# OCI metadata. org.opencontainers.image.source links the GHCR package to this
# repository; the publish workflow overrides these with version and revision
# labels.
LABEL org.opencontainers.image.source="https://github.com/heysarver/auth-api" \
      org.opencontainers.image.title="auth-api-migrations" \
      org.opencontainers.image.description="Liquibase migration image for the Authentication API" \
      org.opencontainers.image.licenses="MIT"

# Set working directory
WORKDIR /liquibase/changelog

# Copy migration files (build context is migrations/ directory)
COPY changelog/ ./
COPY liquibase.properties.example ./liquibase.properties.template

# Copy entrypoint script (already executable from host)
COPY docker-entrypoint.sh /docker-entrypoint.sh

ENTRYPOINT ["/docker-entrypoint.sh"]
