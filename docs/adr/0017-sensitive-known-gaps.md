# Sensitive misses stay out of the public repo

A **sensitive miss** is a coverage gap that is high value, high severity,
or has been proven to facilitate a real-world attack. Anyone who thinks a
gap may meet that bar reports it privately through the advisory form, and
maintainers decide whether it stays private. It is kept out of this repo and tracked
as a GitHub Security Advisory. Every other coverage gap is tracked in the
open as a known-gap `todo` (ADR 0016).

A sensitive miss has no `todo`, fixture, issue, PR text, commit message,
or CHANGELOG line in this repo that exposes the shape. Once the scanner
catches it, the fix may add a public positive test.

## Consequences

There is no public CI tripwire for a sensitive miss; the advisory is the
record until the fix lands. No test asserts that a miss stays silent
(ADR 0016).
