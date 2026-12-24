# Detection is approximate, and a rule changes only for a probable case

The scanner mostly reads prose: instructions written for an agent. It reads them with deterministic patterns, which match wording and do not understand meaning, so it will never be hermetic: every rule has misses and false positives. Each new rule, and each change to one, lets a reviewer invent dozens more of both. Answering each with a narrower pattern never ends, and it leaves rules nobody can read or safely change.

So a new attack shape or false positive is judged by how probable it is, before any detection code changes:

- **Probable:** it was seen in a real repo, a labelled corpus or a user report, or it is a plain variant of one that was, or a maintainer judges it likely in a real repo. It may change a rule.
- **Improbable:** someone constructed it, and nothing suggests it occurs. It changes no rule. The few worth remembering are held as known-gap `todo`s (ADR 0016), a sensitive miss is reported privately (ADR 0017), and the rest are dropped.

Three rules follow:

- **The change is in proportion to the evidence:** a probable case gets the simplest pattern that covers it. Reshaping a rule takes a measured result on a labelled corpus, never a list of edge cases.
- **In doubt, the rule reports:** a false positive costs the user a look, and a miss costs them the attack. A false positive is an accepted cost, and no rule is narrowed to remove an improbable one.
- **An improbable case never blocks a change:** in review it is a note or a `todo`, never something to fix first.

## Rejected

Fixing every case a review turns up. Each fix is small and looks like progress, but the next review finds as many again, because the limit is the pattern approach and not the pattern.

## Consequences

The scanner ships with known false positives and known misses, some of them written down and left unfixed. A real attack that uses a shape judged improbable is missed until it is seen once.
