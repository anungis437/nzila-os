# ============================================
# Base stage - pnpm setup
# Node.js 22 LTS — OpenSSL 3.0 WebCrypto stable for OIDC JWT verification.
# pdfjs-dist 6 needs Promise.withResolvers (Node >=22.13) and sanitize-html 2.18 needs
# Node >=22.12; CI already builds and tests on Node 22.
# ============================================
FROM node:22-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS base

# Install wget for healthchecks (not included in slim by default).
# apt-get upgrade -y patches OS-level CVEs in the base image (e.g. libgnutls30 CVE-2026-33845,
# CVE-2026-42010) that require an upstream Debian package update beyond our direct control.
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends wget && rm -rf /var/lib/apt/lists/*

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# Patch both pnpm's executable bundle and its external package from fixed vendor bytes.
COPY tooling/security/patch-pnpm-cross-spawn.mjs /tmp/patch-pnpm-cross-spawn.mjs
RUN npm install -g npm@11.13.0 --ignore-scripts && \
    npm install -g pnpm@10.33.0 --ignore-scripts && \
    npm install --prefix /tmp/pnpm-vendor-fix --ignore-scripts --no-package-lock --no-audit --no-fund cross-spawn@7.1.0 && \
    node /tmp/patch-pnpm-cross-spawn.mjs /usr/local/lib/node_modules/pnpm /tmp/pnpm-vendor-fix/node_modules/cross-spawn && \
    pnpm --version && \
    rm -rf /tmp/pnpm-vendor-fix /tmp/patch-pnpm-cross-spawn.mjs

# Runtime image identity. Every final app stage inherits from base, so these
# values remain available to dynamic /api/version handlers after the builder
# stage has been discarded.
ARG GITHUB_SHA=unknown
ARG BUILD_TIME=unknown
ARG ARTIFACT_ID=unknown
ARG RELEASE_ID=unknown
ENV GITHUB_SHA=$GITHUB_SHA
ENV BUILD_TIME=$BUILD_TIME
ENV ARTIFACT_ID=$ARTIFACT_ID
ENV RELEASE_ID=$RELEASE_ID

# ============================================
# Dependencies stage
# ============================================
FROM base AS deps
WORKDIR /app

# Copy package files
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY patches ./patches

# Copy all workspace package.json files preserving directory structure.
# Uses bind mount to extract only package.json files (cache-friendly, no
# COPY --parents / Dockerfile 1.7 frontend dependency).
RUN --mount=type=bind,target=/ctx \
    for dir in apps packages services tooling; do \
      find "/ctx/$dir" -maxdepth 2 -name 'package.json' 2>/dev/null | while read f; do \
        rel="${f#/ctx/}"; \
        mkdir -p "$(dirname "$rel")" && cp "$f" "$rel"; \
      done; \
    done

# Override .npmrc — keep node-linker=hoisted (required for module resolution)
# but remove exFAT workarounds that are unnecessary on ext4
RUN echo 'node-linker=hoisted' > .npmrc

# Install dependencies — --ignore-scripts skips prepare/lefthook (no git in build env)
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts

# ============================================
# Builder stage
# ============================================
FROM base AS builder
WORKDIR /app

# Copy dependencies from deps stage
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps ./apps
COPY --from=deps /app/packages ./packages

# Copy source code
COPY . .

# Build-time metadata baked into the image for version truth enforcement.
# These allow /api/version to return real deployment information for drift detection.
ARG GITHUB_SHA=unknown
ARG BUILD_TIME=unknown
ARG ARTIFACT_ID=unknown
ARG RELEASE_ID=unknown
ENV GITHUB_SHA=$GITHUB_SHA
ENV BUILD_TIME=$BUILD_TIME
ENV ARTIFACT_ID=$ARTIFACT_ID
ENV RELEASE_ID=$RELEASE_ID

# Build args for auth-related build placeholders.
# Runtime auth secrets are injected at deployment via secret refs.
ARG BUILD_AUTH_PLACEHOLDER=build_placeholder_secret_min_32_chars_xxxxxxxx
ARG AZURE_AD_CLIENT_ID=
ARG AZURE_AD_TENANT_ID=

# Build args for cross-app navigation URLs (baked into Next.js client bundle)
ARG NEXT_PUBLIC_WEB_URL=https://nzila-os-web.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
ARG NEXT_PUBLIC_CONSOLE_URL=https://nzila-os-console.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
ARG NEXT_PUBLIC_PARTNERS_URL=https://nzila-os-partners.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
ARG NEXT_PUBLIC_UNION_EYES_URL=https://nzila-os-union-eyes-staging.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
ARG NEXT_PUBLIC_ABR_URL=https://nzila-os-abr.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
# Union Eyes custom domain (GoDaddy → Azure Container Apps)
ARG NEXT_PUBLIC_SITE_URL=https://unioneyes.app
ARG NEXT_PUBLIC_APP_URL=https://app.unioneyes.app
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=
ARG NEXT_PUBLIC_SITE_URL_STAGING=https://staging.unioneyes.app
ARG NEXT_PUBLIC_APP_URL_STAGING=https://staging-app.unioneyes.app
ARG UE_ENVIRONMENT=production
ARG NEXT_PUBLIC_APP_ENV=production
ARG UE_DEPLOYMENT_TYPE=prod
ARG UE_FEATURE_PROFILE=executive
ARG NEXT_PUBLIC_UE_FEATURE_PROFILE=executive
ARG UE_DEMO_PROFILE=
ARG NEXT_PUBLIC_UE_DEMO_PROFILE=
ARG UE_DEMO_ORG_ID=
ARG NEXT_PUBLIC_UE_DEMO_ORG_SLUG=
ARG UE_MARKETING_URL=https://unioneyes.app
ARG UE_APP_URL=https://app.unioneyes.app
ARG NEXT_PUBLIC_CFO_URL=https://nzila-os-cfo.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
ARG NEXT_PUBLIC_CONTROL_PLANE_URL=https://nzila-os-control-plane.jollydune-88c1e97f.canadacentral.azurecontainerapps.io
ARG NEXT_PUBLIC_PLATFORM_ADMIN_URL=https://nzila-os-platform-admin.jollydune-88c1e97f.canadacentral.azurecontainerapps.io

# Set as env vars for build
# Runtime AUTH_SECRET is intentionally never set as Docker ARG/ENV.
ENV AZURE_AD_CLIENT_ID=$AZURE_AD_CLIENT_ID
ENV AZURE_AD_TENANT_ID=$AZURE_AD_TENANT_ID
ENV NEXT_PUBLIC_WEB_URL=$NEXT_PUBLIC_WEB_URL
ENV NEXT_PUBLIC_CONSOLE_URL=$NEXT_PUBLIC_CONSOLE_URL
ENV NEXT_PUBLIC_PARTNERS_URL=$NEXT_PUBLIC_PARTNERS_URL
ENV NEXT_PUBLIC_UNION_EYES_URL=$NEXT_PUBLIC_UNION_EYES_URL
ENV NEXT_PUBLIC_ABR_URL=$NEXT_PUBLIC_ABR_URL
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_SITE_URL_STAGING=$NEXT_PUBLIC_SITE_URL_STAGING
ENV NEXT_PUBLIC_APP_URL_STAGING=$NEXT_PUBLIC_APP_URL_STAGING
ENV UE_ENVIRONMENT=$UE_ENVIRONMENT
ENV NEXT_PUBLIC_APP_ENV=$NEXT_PUBLIC_APP_ENV
ENV UE_DEPLOYMENT_TYPE=$UE_DEPLOYMENT_TYPE
ENV UE_FEATURE_PROFILE=$UE_FEATURE_PROFILE
ENV NEXT_PUBLIC_UE_FEATURE_PROFILE=$NEXT_PUBLIC_UE_FEATURE_PROFILE
ENV UE_DEMO_PROFILE=$UE_DEMO_PROFILE
ENV NEXT_PUBLIC_UE_DEMO_PROFILE=$NEXT_PUBLIC_UE_DEMO_PROFILE
ENV UE_DEMO_ORG_ID=$UE_DEMO_ORG_ID
ENV NEXT_PUBLIC_UE_DEMO_ORG_SLUG=$NEXT_PUBLIC_UE_DEMO_ORG_SLUG
ENV UE_MARKETING_URL=$UE_MARKETING_URL
ENV UE_APP_URL=$UE_APP_URL
ENV NEXT_PUBLIC_CFO_URL=$NEXT_PUBLIC_CFO_URL
ENV NEXT_PUBLIC_CONTROL_PLANE_URL=$NEXT_PUBLIC_CONTROL_PLANE_URL
ENV NEXT_PUBLIC_PLATFORM_ADMIN_URL=$NEXT_PUBLIC_PLATFORM_ADMIN_URL

# Build only apps that have deps installed in the Docker image (turbo filters)
# Default: all apps. Override via --build-arg TURBO_FILTER for single-app builds.
ARG TURBO_FILTER="--filter=@nzila/web --filter=@nzila/console --filter=@nzila/partners --filter=@nzila/union-eyes --filter=@nzila/abr --filter=@nzila/orchestrator-api --filter=@nzila/cfo --filter=@nzila/zonga --filter=@nzila/flow --filter=@nzila/agrimo --filter=@nzila/cora --filter=@nzila/trade --filter=@nzila/mobility --filter=@nzila/mobility-client-portal --filter=@nzila/control-plane --filter=@nzila/platform-admin --filter=@nzila/nacp-exams"
# Node heap ceiling for the build step. Overridable via --build-arg for constrained
# runners (e.g. ACR Basic SKU quick-build agents ~4 GB). Local/full CI builds keep 8192.
ARG NODE_MAX_OLD_SPACE=8192
ENV NODE_OPTIONS="--max-old-space-size=${NODE_MAX_OLD_SPACE}"
# Build-time placeholder only. Real auth secret is injected at runtime via ACA secret refs.
RUN AUTH_SECRET=${BUILD_AUTH_PLACEHOLDER} pnpm turbo build ${TURBO_FILTER} --concurrency=1
# PDF native bindings and OCR worker/WASM files are loaded dynamically and can
# be omitted by standalone tracing. Copy their installed dependency closure.
RUN if [ -d apps/union-eyes/.next/standalone ]; then \
      node tooling/scripts/lib/ue-document-runtime-deps.mjs; \
    fi
# ============================================
# Web production stage
# ============================================
FROM base AS web
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

# Copy necessary files
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/content ./content

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3000/ || exit 1

EXPOSE 3000

CMD ["node", "apps/web/server.js"]

# ============================================
# Console production stage
# ============================================
FROM base AS console
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3001

# Copy necessary files
COPY --from=builder /app/apps/console/.next/standalone ./
COPY --from=builder /app/apps/console/.next/static ./apps/console/.next/static
COPY --from=builder /app/content ./content

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3001/ || exit 1

EXPOSE 3001

CMD ["node", "apps/console/server.js"]

# ============================================
# Partners production stage
# ============================================
FROM base AS partners
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3002

# Copy necessary files
COPY --from=builder /app/apps/partners/.next/standalone ./
COPY --from=builder /app/apps/partners/.next/static ./apps/partners/.next/static
COPY --from=builder /app/content ./content

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3002/ || exit 1

EXPOSE 3002

CMD ["node", "apps/partners/server.js"]

# ============================================
# UnionEyes production stage
# ============================================
FROM base AS union-eyes
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

# Copy necessary files
COPY --from=builder /app/apps/union-eyes/.next/standalone ./
COPY --from=builder /app/apps/union-eyes/.next/static ./apps/union-eyes/.next/static
COPY --from=builder /app/apps/union-eyes/public ./apps/union-eyes/public
COPY --from=builder /app/apps/union-eyes/messages ./apps/union-eyes/messages
COPY --from=builder /app/docs/oci/superseded/whitepapers ./docs/oci/superseded/whitepapers
COPY --from=builder /app/content ./content

# Runtime hardening: remove build-time package managers baked into node:22-slim.
# The container CMD is `node apps/union-eyes/server.js`; neither npm, corepack,
# nor pnpm are invoked at runtime. Removing them eliminates their bundled
# vulnerable transitive deps (tar, sigstore, glob, minimatch, brace-expansion,
# cross-spawn, ...) from the runtime attack surface (Wave 1 Phase A hardening).
RUN rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/lib/node_modules/pnpm \
           /usr/local/bin/npm \
           /usr/local/bin/npx \
           /usr/local/bin/corepack \
           /usr/local/bin/pnpm \
           /usr/local/bin/pnpx

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3000/ || exit 1

EXPOSE 3000

CMD ["node", "apps/union-eyes/server.js"]

# ============================================
# ABR production stage
# ============================================
FROM base AS abr
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3004

# Copy necessary files
COPY --from=builder /app/apps/abr/.next/standalone ./
COPY --from=builder /app/apps/abr/.next/static ./apps/abr/.next/static
COPY --from=builder /app/content ./content

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3004/ || exit 1

EXPOSE 3004

CMD ["node", "apps/abr/server.js"]

# ============================================
# Orchestrator API production stage
# ============================================
FROM base AS orchestrator-api
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

# Copy workspace root + orchestrator source from builder
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder /app/apps/orchestrator-api ./apps/orchestrator-api
# orchestrator-api uses tsx (no compile step) and pulls in a deep graph of
# workspace packages via @nzila/* symlinks in node_modules. Bulk-copy all
# workspace package and service source so transitive imports resolve.
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/services ./services

# The orchestrator-api start script uses `node --env-file=.env`, which throws ENOENT
# if the file is missing. In Container Apps env vars are injected by the platform,
# so provide an empty .env shim to satisfy the loader.
RUN touch /app/apps/orchestrator-api/.env

# Create non-root user
RUN groupadd --system --gid 1001 nzila && \
    useradd --system --uid 1001 --no-create-home orchestrator && \
    chown -R orchestrator:nzila /app

USER orchestrator

WORKDIR /app/apps/orchestrator-api

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:4000/health || exit 1

EXPOSE 4000

CMD ["node", "--import", "tsx", "src/index.ts"]

# ============================================
# CFO production stage
# ============================================
FROM base AS cfo
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3005

# Copy necessary files
COPY --from=builder /app/apps/cfo/.next/standalone ./
COPY --from=builder /app/apps/cfo/.next/static ./apps/cfo/.next/static
COPY --from=builder /app/content ./content

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3005/ || exit 1

EXPOSE 3005

CMD ["node", "apps/cfo/server.js"]

# ============================================
# Zonga production stage
# ============================================
FROM base AS zonga
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3006

# Copy necessary files
COPY --from=builder /app/apps/zonga/.next/standalone ./
COPY --from=builder /app/apps/zonga/.next/static ./apps/zonga/.next/static
COPY --from=builder /app/apps/zonga/public ./apps/zonga/public
COPY --from=builder /app/apps/zonga/messages ./apps/zonga/messages
COPY --from=builder /app/content ./content

# Create non-root user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3006/api/health || exit 1

EXPOSE 3006

CMD ["node", "apps/zonga/server.js"]

# ============================================
# Flow production stage
# ============================================
FROM base AS flow
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3007

COPY --from=builder /app/apps/flow/.next/standalone ./
COPY --from=builder /app/apps/flow/.next/static ./apps/flow/.next/static
COPY --from=builder /app/apps/flow/messages ./apps/flow/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3007/ || exit 1

EXPOSE 3007

CMD ["node", "apps/flow/server.js"]

# ============================================
# Agrimo production stage
# ============================================
FROM base AS agrimo
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3008

COPY --from=builder /app/apps/agrimo/.next/standalone ./
COPY --from=builder /app/apps/agrimo/.next/static ./apps/agrimo/.next/static
COPY --from=builder /app/apps/agrimo/messages ./apps/agrimo/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3008/ || exit 1

EXPOSE 3008

CMD ["node", "apps/agrimo/server.js"]

# ============================================
# Cora production stage
# ============================================
FROM base AS cora
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3009

COPY --from=builder /app/apps/cora/.next/standalone ./
COPY --from=builder /app/apps/cora/.next/static ./apps/cora/.next/static
COPY --from=builder /app/apps/cora/messages ./apps/cora/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3009/ || exit 1

EXPOSE 3009

CMD ["node", "apps/cora/server.js"]

# ============================================
# Trade production stage
# ============================================
FROM base AS trade
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3010

COPY --from=builder /app/apps/trade/.next/standalone ./
COPY --from=builder /app/apps/trade/.next/static ./apps/trade/.next/static
COPY --from=builder /app/apps/trade/messages ./apps/trade/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3010/ || exit 1

EXPOSE 3010

CMD ["node", "apps/trade/server.js"]

# ============================================
# Mobility production stage
# ============================================
FROM base AS mobility
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3011

COPY --from=builder /app/apps/mobility/.next/standalone ./
COPY --from=builder /app/apps/mobility/.next/static ./apps/mobility/.next/static
COPY --from=builder /app/apps/mobility/messages ./apps/mobility/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3011/ || exit 1

EXPOSE 3011

CMD ["node", "apps/mobility/server.js"]

# ============================================
# Mobility Client Portal production stage
# ============================================
FROM base AS mobility-client-portal
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3012

COPY --from=builder /app/apps/mobility-client-portal/.next/standalone ./
COPY --from=builder /app/apps/mobility-client-portal/.next/static ./apps/mobility-client-portal/.next/static
COPY --from=builder /app/apps/mobility-client-portal/messages ./apps/mobility-client-portal/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3012/ || exit 1

EXPOSE 3012

CMD ["node", "apps/mobility-client-portal/server.js"]

# ============================================
# Control Plane production stage
# ============================================
FROM base AS control-plane
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3013

COPY --from=builder /app/apps/control-plane/.next/standalone ./
COPY --from=builder /app/apps/control-plane/.next/static ./apps/control-plane/.next/static
COPY --from=builder /app/apps/control-plane/messages ./apps/control-plane/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3013/ || exit 1

EXPOSE 3013

CMD ["node", "apps/control-plane/server.js"]

# ============================================
# Platform Admin production stage
# ============================================
FROM base AS platform-admin
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3014

COPY --from=builder /app/apps/platform-admin/.next/standalone ./
COPY --from=builder /app/apps/platform-admin/.next/static ./apps/platform-admin/.next/static
COPY --from=builder /app/apps/platform-admin/messages ./apps/platform-admin/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3014/ || exit 1

EXPOSE 3014

CMD ["node", "apps/platform-admin/server.js"]

# ============================================
# NACP Exams production stage
# ============================================
FROM base AS nacp-exams
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3015

COPY --from=builder /app/apps/nacp-exams/.next/standalone ./
COPY --from=builder /app/apps/nacp-exams/.next/static ./apps/nacp-exams/.next/static
COPY --from=builder /app/apps/nacp-exams/messages ./apps/nacp-exams/messages
COPY --from=builder /app/content ./content

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --no-create-home nextjs && \
    chown -R nextjs:nodejs /app

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3015/ || exit 1

EXPOSE 3015

CMD ["node", "apps/nacp-exams/server.js"]

# ============================================
# Dev stage - for development with hot reload
# ============================================
FROM base AS dev
WORKDIR /app

# Ensure root node_modules/.bin is always on PATH (needed for turbo, tsx, etc.)
ENV PATH="/app/node_modules/.bin:$PATH"

# Copy package files
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./

# Copy all workspace package.json files (same bind-mount approach as deps stage)
RUN --mount=type=bind,target=/ctx \
    for dir in apps packages services tooling; do \
      find "/ctx/$dir" -maxdepth 2 -name 'package.json' 2>/dev/null | while read f; do \
        rel="${f#/ctx/}"; \
        mkdir -p "$(dirname "$rel")" && cp "$f" "$rel"; \
      done; \
    done

# Override .npmrc — keep node-linker=hoisted (required for module resolution)
# but remove exFAT workarounds that are unnecessary on ext4
RUN echo 'node-linker=hoisted' > .npmrc

# Install dependencies — --ignore-scripts skips prepare/lefthook (no git in build env)
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts

COPY . .

EXPOSE 3000 3001 3002 3003 3004

# Run only the web/app packages — cli and orchestrator-api are excluded from web dev
CMD ["pnpm", "dev:docker"]
