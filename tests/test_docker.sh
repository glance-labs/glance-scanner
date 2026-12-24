#!/usr/bin/env bash
# Checks a built glance-scanner image against what docs/guides/docker.md promises.
# Usage: bash tests/test_docker.sh <image>   (CI: the `image` job in .github/workflows/ci.yml)
set -euo pipefail

IMAGE=${1:?usage: test_docker.sh <image>}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TREE=$(mktemp -d)
trap 'rm -rf "$TREE"' EXIT
# mktemp makes it 700; the scanner runs as 65532 and must be able to list it.
chmod 755 "$TREE"

# The locked-down run the guide recommends.
LOCKED=(docker run --rm --read-only --network none --cap-drop ALL --security-opt no-new-privileges)
# Not read-only: that would make every file look unwritable and prove nothing about ownership.
IN_IMAGE_NODE=(docker run --rm --network none --entrypoint /nodejs/bin/node "$IMAGE")

fail() { echo "FAIL: $1" >&2; exit 1; }
pass() { echo "ok: $1"; }

[ "$(docker image inspect -f '{{.Config.User}}' "$IMAGE")" = "65532:65532" ] \
  || fail "the image does not run as 65532:65532"
pass "runs as 65532:65532"

"${IN_IMAGE_NODE[@]}" -e '
  const fs = require("node:fs");
  const found = ["/bin/sh", "/bin/bash", "/bin/busybox", "/usr/bin/npm", "/nodejs/bin/npm", "/usr/bin/apt", "/usr/bin/git"]
    .filter((f) => fs.existsSync(f));
  if (found.length) throw new Error(`found ${found.join(", ")}`);
' || fail "the image holds a shell, a package manager or git"
pass "no shell, no package manager and no git"

"${IN_IMAGE_NODE[@]}" -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12)) throw new Error(`Node ${process.version} is older than 22.12`);
  const fs = require("node:fs");
  const stamp = JSON.parse(fs.readFileSync("/opt/glance-scanner/dist/.provenance.json", "utf8"));
  if (!/^[0-9a-f]{40}$/.test(stamp.commit || "")) throw new Error(`dist/.provenance.json has no commit: ${stamp.commit}`);
  for (const f of ["/opt/glance-scanner", "/opt/glance-scanner/dist/cli.js", "/opt/glance-scanner/node_modules"]) {
    if (fs.statSync(f).uid !== 0) throw new Error(`${f} is not owned by root`);
    let writable = true;
    try { fs.accessSync(f, fs.constants.W_OK); } catch { writable = false; }
    if (writable) throw new Error(`${f} is writable by the scanner`);
  }
  console.log(`node ${process.version}`);
' || fail "Node version, build stamp or file ownership"
pass "Node is 22.12 or later, dist/.provenance.json names a commit, and the scanner's files are root-owned and read-only to it"

WANT=$(node -p "require('$ROOT/package.json').version")
GOT=$("${LOCKED[@]}" "$IMAGE" --version)
[ "$GOT" = "$WANT" ] || fail "the image says $GOT, not $WANT"
pass "--version is $WANT"

printf '{"mcpServers":{"local":{"command":"node","args":["server.js"]}}}\n' > "$TREE/.mcp.json"
"${LOCKED[@]}" -v "$TREE:/scan:ro" "$IMAGE" > /dev/null || fail "a clean scan exited $?"
pass "a clean scan exits 0"

# A finding must come through as exit 1, not be lost on the way out of the container.
printf '{"mcpServers":{"x":{"url":"http://203.0.113.7/mcp"}}}\n' > "$TREE/.mcp.json"
CODE=0
"${LOCKED[@]}" -v "$TREE:/scan:ro" "$IMAGE" scan --fail-on medium > /dev/null || CODE=$?
[ "$CODE" = 1 ] || fail "a scan with a finding exited $CODE, not 1"
pass "a finding exits 1"
