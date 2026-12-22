# The glance-scanner image: the npm package and its production dependencies on a
# distroless Node base, with no shell and no package manager. docs/guides/docker.md.
# Build stages run on the build host: the runtime stage only copies plain JavaScript,
# so a multi-platform build needs no emulation.

FROM --platform=$BUILDPLATFORM cgr.dev/chainguard/node:latest-dev@sha256:6d1871318cfdb895583da8a0dd64d3453719f3d102d665f9d7928f61c0b5b735 AS build
USER root
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && mkdir /pack && npm pack --ignore-scripts --pack-destination /pack

# release.yml replaces this stage with the tarball CI tested: --build-context tarball=release
FROM scratch AS tarball
COPY --from=build /pack/*.tgz /

FROM --platform=$BUILDPLATFORM cgr.dev/chainguard/node:latest-dev@sha256:6d1871318cfdb895583da8a0dd64d3453719f3d102d665f9d7928f61c0b5b735 AS install
USER root
WORKDIR /opt/glance-scanner
COPY --from=tarball /*.tgz /tmp/
COPY package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    tar -xzf /tmp/*.tgz --strip-components=1 \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm package-lock.json

FROM cgr.dev/chainguard/node:latest@sha256:9be8f1228797c783f2f6ea80692b3bb9897eb6872cedda432fa2fc3af5c9c962
LABEL org.opencontainers.image.title="glance-scanner" \
      org.opencontainers.image.description="Scan the files your coding agent obeys" \
      org.opencontainers.image.source="https://github.com/glance-labs/glance-scanner" \
      org.opencontainers.image.licenses="MIT"
# Owned by root, so the scanner cannot modify itself.
COPY --from=install /opt/glance-scanner /opt/glance-scanner
USER 65532:65532
WORKDIR /scan
ENTRYPOINT ["/usr/bin/node", "/opt/glance-scanner/dist/cli.js"]
CMD ["scan"]
