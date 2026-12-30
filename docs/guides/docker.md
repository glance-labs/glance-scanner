# Run the scanner in a container

Each release of `glance-scanner` from 4.1.0 on is also a container image on
GitHub's container registry, `ghcr.io`. Use it where you would rather pull an
image than install Node, or where a scan should run with no network and no
write access. The image runs the same CLI as `npx glance-scanner`, with the
same flags and exit codes.

## Pull the image

The image is public, so `docker pull` needs no `docker login` and no GitHub
account:

```bash
docker pull ghcr.io/glance-labs/glance-scanner:v5
```

It is built for `linux/amd64` and `linux/arm64`, and Docker picks the one that
matches your machine. Every published tag is listed on the
[package page](https://github.com/glance-labs/glance-scanner/pkgs/container/glance-scanner),
and [Tags](#tags) says which one to use. `docker run` pulls the image itself
the first time, so the pull is optional.

## Scan a directory

Mount the directory read-only at `/scan`. The image runs `scan` there by
default:

```bash
docker run --rm -v "$PWD:/scan:ro" ghcr.io/glance-labs/glance-scanner:v5
```

Anything after the image name replaces the default command, so the flags go
after `scan`:

```bash
docker run --rm -v "$PWD:/scan:ro" ghcr.io/glance-labs/glance-scanner:v5 scan --json
docker run --rm ghcr.io/glance-labs/glance-scanner:v5 --version
```

## Run it locked down

`scan` writes nothing and never uses the network, so it runs under the
tightest settings Docker has:

```bash
docker run --rm \
  --read-only --network none \
  --cap-drop ALL --security-opt no-new-privileges \
  -v "$PWD:/scan:ro" \
  ghcr.io/glance-labs/glance-scanner:v5
```

CI runs the image with these settings on every change, and a change that
breaks it cannot merge.

## Tags

| Tag | Points at | Moves |
| --- | --- | --- |
| `vX.Y.Z` | that release | never |
| `vX.Y` | the newest patch of `X.Y` | with each patch |
| `vX` | the newest release of major `X` | with each minor and patch |
| `latest` | the newest release | with each release, majors included |
| `vX.Y.Z-rc.N` | that release candidate | never |

Tags carry a `v`, as the git tags and GitHub releases do.

A release candidate gets only its exact tag. `latest` and the major tag never
point at one.

A new detection can fail a pipeline that passed the day before, and a major
release can change the command line. In CI, pin the major tag at least. To
review each release before it runs, pin the exact version, or the digest:

```bash
docker buildx imagetools inspect ghcr.io/glance-labs/glance-scanner:v5.0.0
docker run --rm -v "$PWD:/scan:ro" ghcr.io/glance-labs/glance-scanner@sha256:<digest>
```

## Reports and exit codes

The report goes to stdout and the log to stderr, as with the CLI. Redirect
stdout on the host to keep a report:

```bash
docker run --rm -v "$PWD:/scan:ro" ghcr.io/glance-labs/glance-scanner:v5 scan --sarif > glance.sarif
```

`docker run` exits with the scanner's code: 0 is a complete scan with nothing
at or above `--fail-on`, 1 is findings at or above it, 2 is an incomplete scan
or an error. See [Exit codes](../../README.md#exit-codes).

A baseline or allow file is read from inside the container. The scanned tree's
own `.glance/` files are under `/scan` already. A `--baseline` file from
elsewhere needs its own mount:

```bash
docker run --rm \
  -v "$PWD:/scan:ro" -v "$PWD/../baseline.yml:/baseline.yml:ro" \
  ghcr.io/glance-labs/glance-scanner:v5 scan --baseline /baseline.yml
```

## Home and global agent paths

The container's home directory, `/home/nonroot`, is empty, so
`--scan-global-common-paths` finds nothing there. To check your own agent
setup along with a project, mount your home read-only and point `HOME` at it:

```bash
docker run --rm \
  -v "$PWD:/scan:ro" -v "$HOME:/host-home:ro" -e HOME=/host-home \
  ghcr.io/glance-labs/glance-scanner:v5 scan --scan-global-common-paths
```

The same `HOME` gives the scanner your user config, `~/.glance/config.json`.
The report prints paths as the container sees them, under `/host-home`.

## Files only you can read

The scanner runs as uid 65532. On a Linux host, a mounted file that only its
owner can read, such as a mode `600` file under `~/.claude`, does not open for
it. The scan reports it as `scan incomplete: could not scan ...` and exits 2.
To read those files, run the scanner as yourself:

```bash
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD:/scan:ro" -v "$HOME:/host-home:ro" -e HOME=/host-home \
  ghcr.io/glance-labs/glance-scanner:v5 scan --scan-global-common-paths
```

## In CI

Run the image with `docker run` from a job step, as above. In GitHub Actions:

```yaml
- run: >-
    docker run --rm --read-only --network none
    -v "$PWD:/scan:ro"
    ghcr.io/glance-labs/glance-scanner:v5 scan --sarif > "$RUNNER_TEMP/glance.sarif"
```

The image has no shell, so it cannot be a CI job's own image where the job
runs a script inside it: GitLab's `image:`, Jenkins' `docker.image().inside`,
or a CircleCI Docker executor. On those, run `docker run` from the job, or
install the scanner from npm as the [integration guides](../integrations/README.md)
show.

## What `--repo` needs

The image has no `git`, so `scan --repo` fails in it. Clone on the host and
scan the clone:

```bash
git clone --depth 1 https://github.com/owner/repo.git /tmp/repo
docker run --rm -v /tmp/repo:/scan:ro ghcr.io/glance-labs/glance-scanner:v5
```

## What is in the image

- **Base:** Google's distroless `nodejs24-debian13` image, pinned by digest.
  It holds Node.js 24 and the libraries it needs, and no other program: no
  shell, no package manager, no `git`. CI checks this on every change.
- **Scanner:** the npm package, packed from the release's git tag as npm's is,
  with its production dependencies as `package-lock.json` pins them. Nothing
  else from the repository.
- **User:** uid and gid 65532, not root. The scanner's files are owned by root,
  so the process cannot change them.
- **Platforms:** `linux/amd64` and `linux/arm64`.

Dependabot proposes new base image digests weekly, and each one must pass the
same CI as any other change. The Node major moves by hand, with a release. A
published image is never rebuilt: a base image fix reaches you with the next
release. To scan the image yourself:

```bash
trivy image ghcr.io/glance-labs/glance-scanner:v5
```

## Verify an image

Each pushed image carries a GitHub build attestation, signed by the release
workflow. Check it with the GitHub CLI:

```bash
gh attestation verify oci://ghcr.io/glance-labs/glance-scanner:v5.0.0 \
  --repo glance-labs/glance-scanner
```

It also carries BuildKit's SBOM and provenance:

```bash
docker buildx imagetools inspect ghcr.io/glance-labs/glance-scanner:v5.0.0 --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/glance-labs/glance-scanner:v5.0.0 --format '{{ json .Provenance }}'
```

## Build it yourself

From a clone of the repository:

```bash
docker build --build-arg SOURCE_COMMIT="$(git rev-parse HEAD)" -t glance-scanner .
docker run --rm -v "$PWD:/scan:ro" glance-scanner
```

The image holds no `.git`. `SOURCE_COMMIT` is how the build records which
commit it came from, in `/opt/glance-scanner/dist/.provenance.json`, as the npm
package does. Leave it out and that record says the commit is unknown.

The release workflow builds the same Dockerfile on the release's tag, for
both platforms.
