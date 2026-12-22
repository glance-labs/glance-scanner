# The glance-scanner image: the npm package and its production dependencies on a
# distroless Node base, with no shell and no package manager. docs/guides/docker.md.

# Runs on the build host: the runtime stage only copies plain JavaScript,
# so a multi-platform build needs no emulation.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts --no-audit --no-fund
COPY . .

# .git stays out of the image, so the build is told its commit for dist/.provenance.json.
ARG SOURCE_COMMIT SOURCE_BRANCH SOURCE_DIRTY
WORKDIR /opt/glance-scanner
RUN --mount=type=cache,target=/root/.npm \
    npm --prefix /src run build \
 && npm pack /src --ignore-scripts --pack-destination /tmp \
 && tar -xzf /tmp/*.tgz --strip-components=1 --no-same-owner \
 && cp /src/package-lock.json . \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm package-lock.json

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe

# Owned by root, so the scanner cannot modify itself.
COPY --from=build --chown=0:0 /opt/glance-scanner /opt/glance-scanner
USER 65532:65532
WORKDIR /scan
ENTRYPOINT ["/nodejs/bin/node", "/opt/glance-scanner/dist/cli.js"]
CMD ["scan"]
