# FX pre-EA candidate candle integrity shadow

`node --test shadow.test.mjs` runs the pinned and synthetic cases.
`node shadow.mjs august.json` prints a report (no attempt at repair).
The three November scenarios are keyed by pair in `november.json`.
`sha256sum -c SHA256SUMS` checks files. No deployment, engine call, write,
policy change, replacement candle, data-source choice or release decision.

Every requested UTC hour is explicitly declared. H1 is closed only when
its opening time + 3600 seconds is <= the candidate capture time. The same
rule with prior capture applies to overlapping revisions. An absent prior
hour that was in progress is newly closed, not missing prior coverage.
A missing candidate H1 cannot be filled from M30 and can report separately
from a candidate tail regression. Provide complete snapshot tails for a
production-grade regression assessment; fixture inputs retain only relevant
rows (August also retains true tails).

The M30 witness needs both aligned half-hour starts, complete at that
file's own capture time, and matching pair/commit/Dukascopy/BID/UTC metadata
with <=15 minute capture skew. Invalid metadata, malformed rows, missing
coverage, fallback and different epochs are reported separately. Open =
first, high=max, low=min, close=second, volume=sum. No resampling is emitted.
Revision fields are prior -> candidate; witness fields are H1 -> M30.
Source metadata is caller-attested, not authenticated by this program.
A whole-file source label alone cannot prove every input's lineage.

Pinned evidence originates in public Dukascopy-labeled
`public/data/{pair}/{h1,m30}.json` under machaniconico/fx-chart-analyzer.
The exact immutable hashes, paths, timestamps and selected raw rows are
embedded. Fixture capture refers to file publication metadata `updatedAt`,
not an independently observed per-request tick/capture time. Exact November
cases are from 088ffdc and 55076f1; August is e5f8e62 and a6264dd.
M30 is same-provider corroboration and does not settle authoritative prices.

If considered for later production shadowing, record baseline before fetch
and observe candidate immediately after fetch, before any analytics/EA.
Do not move the existing hard gate. A pre-commit candidate does not have a
commit hash: wire a verified shared acquisition bundle ID and per-file
digests plus actual capture provenance instead. Not implemented here.
