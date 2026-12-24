# Builds the browser version of the app. web-release.sh runs this and takes the
# files out with `docker build --output`; no image is kept, and the server needs
# no Node toolchain of its own.
#
# Build from the REPO ROOT (the workspace is needed to install dependencies):
#   docker build -f deploy/liquidweb/web.Dockerfile --output type=local,dest=./web-build .
FROM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@9.12.0 --activate
WORKDIR /workspace

# Same install as the API image: the full workspace context so workspace:* and
# catalog: resolve against the committed lockfile.
COPY .npmrc pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json tsconfig.json ./
COPY lib ./lib
COPY scripts ./scripts
COPY artifacts/mobile ./artifacts/mobile
RUN pnpm install --frozen-lockfile --filter @workspace/mobile... --filter .

# Everything named EXPO_PUBLIC_* is copied into the published script, where
# anyone can read it, so only the values listed here can be passed in. All
# appear on the privacy notice; a section whose value is missing is left out.
ARG EXPO_PUBLIC_DATA_CONTROLLER
ARG EXPO_PUBLIC_DPO_CONTACT
ARG EXPO_PUBLIC_RETENTION_YEARS
ARG EXPO_PUBLIC_HOSTING_STATEMENT

# Production settings are fixed here, not taken from the caller: the page calls
# the API on its own address (/api), which is what lets it keep the session in
# an HttpOnly cookie, and the sample accounts are off.
RUN cd artifacts/mobile \
 && EXPO_PUBLIC_USE_API=true EXPO_PUBLIC_API_BASE_URL=/api EXPO_PUBLIC_ALLOW_DEMO_USERS=false \
    CI=1 EXPO_NO_TELEMETRY=1 \
    pnpm exec expo export --platform web --output-dir /web

FROM scratch
COPY --from=build /web /
