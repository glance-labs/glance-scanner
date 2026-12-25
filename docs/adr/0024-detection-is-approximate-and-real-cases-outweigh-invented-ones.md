# Detection is approximate, and real cases outweigh invented ones

The scanner mostly reads prose: instructions written for an agent. It reads them with deterministic patterns, which match wording and do not understand meaning, so it will never be hermetic: every rule has misses and false positives. Each new rule, and each change to one, lets a reviewer invent dozens more of both. Answering each with a narrower pattern never ends, and it leaves rules nobody can read or safely change.

Coming up with cases is good. It is how a rule gets tighter, and how a false positive is found before a user finds it. Whether a case changes detection code is a matter of weight: the case, against what the change does to the code.

- **Real outweighs synthetic:** a case from an issue, a real scan or a labelled corpus weighs more than one somebody constructed. A synthetic case weighs as much as it is probable.
- **The cost to the code counts:** a small, clear change needs little behind it. A narrow pattern, an exception or a reshaped rule needs real cases behind it.
- **In doubt, the rule reports:** a false positive costs the user a look, and a miss costs them the attack. So an invented attack shape that tightens a rule weighs more than an invented false positive that loosens one.
- **A loop ends:** when a change is three or four review cycles in and each cycle still turns up new cases, stop inventing false positives. The ones left do not block the change. The few worth remembering are held as known-gap `todo`s (ADR 0016), and a sensitive miss is reported privately (ADR 0017).

## Rejected

Fixing every case a review turns up. Each fix is small and looks like progress, but the next review finds as many again, because the limit is the pattern approach and not the pattern.

## Consequences

The scanner ships with known false positives and known misses, some of them written down and left unfixed.
