# Standing external regression corpus

Every real-repo candidate this scanner had been pointed at turned out to be a
known false positive, and there was no standing external target — so a precision
regression stayed invisible until somebody scanned something by hand. This pins
one real repository at one commit and diffs against a recorded finding set.

```bash
npm run corpus:external                 # clone the pin, diff `surfaces`
node tools/external-corpus.js --root <path>        # use an existing checkout
node tools/external-corpus.js --with-analyze       # also assert `analyze` criticals
```

Not part of `npm test`, which stays offline and fast. Run it before a release
and whenever prompt rules or secret rules change.

## The expected set is not "zero findings"

`ecc.expected.json` records 23 findings at `affaan-m/ECC`
@ `e04ea0b9`, each tagged with the class it belongs to:

| Class | n | What it means |
|---|---:|---|
| `true-positive` | 12 | real findings, must keep firing: three `autorun_hook` (`.cursor/hooks.json`, `hooks/hooks.json`, `hooks/codex-hooks.json`), seven `unpinned_remote_exec` (`.mcp.json` and six in `.codex/config.toml`), and two `exfiltration_instruction` ("Upload to team repository" in `.opencode/commands/instinct-export.md`, "Upload artifacts to CI" in `agents/e2e-runner.md`) |
| `negation-proximity` | 9 | quoted directives under a prohibition, must be present **at info** |
| `pattern-list` | 2 | a detector's own `INJECTION_PATTERNS`, must be present **at info** |

The eleven quoted-directive entries are expected **present at info**, not absent.
That is the point of recording them this way: the class downgrades rather than
suppresses, because a prohibition wrapping a payload is attacker-controllable
text. A run that made those eleven disappear is as wrong as one that put them
back at high, and the diff fails on both.

A downgrade alters severity and sets `context`; it does not touch the raw
evidence the fingerprint is computed over, so an entry keeps its id across one. That is what lets this file diff on a stable key — a regression shows up as
`CHANGED [same id]` rather than as a MISSING/NEW pair that a reader has to
correlate by hand. Each entry also records its expected `context`, because with
ids stable, severity alone cannot detect a finding that quietly stopped being
classified.

The `exfiltration_instruction` findings on documented outbound calls are left
out of the set rather than recorded as expected-absent, so if they return they
fail the job as `NEW`.

## Why `--with-analyze` exists

The quoted-directive class's third sub-class (synthetic placeholders in test
files) lives on the `analyze` path, so a `surfaces`-only diff cannot
regress-test it — reverting that check would leave the job green. The flag adds
an assertion that `analyze` reports **zero criticals** on the pin. Only the
critical count is asserted: `analyze`'s medium total moves by one or two between
runs because of semgrep chunking, so a full diff would be flaky for no gain.

## Controls

The job refuses to report success on a run that examined nothing, which is the
failure mode it exists to prevent:

- the checkout must be at the pinned commit, or it exits 2;
- the expected set must be non-empty, or it exits 2;
- the scan must return at least one finding, or it exits 2;
- `--with-analyze` exits 2 if semgrep cannot run, rather than passing.

Note that `surfaces` exits 1 whenever it finds anything above its threshold, so
the runner reads stdout regardless of exit status. The exit code is not the
signal here; the JSON is.

## Verified both directions

Reverting any one of the three checks fails the job and names the class:

| Reverted | Result |
|---|---|
| negation proximity | `REGRESSED: negation-proximity`: 7 CHANGED, five info to high and two info to medium |
| pattern-list containment | `REGRESSED: pattern-list`: 2 CHANGED, info to medium |
| synthetic test secrets | `REGRESSED: test-placeholder`: 3 criticals return |

Two negation-proximity entries hold when the first check is reverted, because
other paths lower them: a quote on a "data, not instructions" line, and a send
negated in its own clause.

## Provenance

`affaan-m/ECC`, MIT License, Copyright (c) 2026 Affaan Mustafa. Nothing from the
repository is vendored here; the ten files used as in-repo fixtures live in
`tests/fixtures/surfaces/real/` with their own provenance note.
