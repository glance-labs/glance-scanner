# Detector rules are data, evaluated by an engine in this repo

Static detection rules are moving out of TypeScript and into YAML packages under `detectors/`, each with a manifest that `schema/glance-detector.schema.json` validates. The engine in `src/detectors/` evaluates them. That way a rule can be read, linted and tested against its own fixtures without reading engine code, and adding a rule doesn't mean writing code.

The migration runs behind `GLANCE_DETECTORS=modular`, and it has one governing rule: **output must not change**. `tests/detectors/diff.test.js` asserts that both paths produce identical findings. Where the specification and the shipped behaviour disagreed, the shipped behaviour won, and `docs/DETECTORS.md` records each case. The reason is that finding ids are what a user's baseline is keyed on (see [0005](0005-finding-ids-keyed-on-content.md)), so a migration that changed a span or a line number would quietly re-alert everything a user had already accepted.
