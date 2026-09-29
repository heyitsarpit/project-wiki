# Performance ledger

This file records each performance change by commit, what work it removes, and
the evidence available for the change. Profile samples and synthetic microbenchmarks
are labeled separately from end-to-end CLI measurements. A speedup claim requires
the same CLI entry, runtime, fixture, and benchmark settings before and after.

## Measurement environment

- Machine: Apple M4 Pro, 24 GiB RAM
- Runtime: Node v24.21.0, macOS `darwin/arm64`
- Large workflow fixture: 66 artifacts, 25,746 lines, 3,331 references,
  1,025 tasks; fixture SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`
- Pre-optimization revision: `28c6ebe`
- Timing method: fresh Node process per sample; preparation and fixture copies
  are outside the timed CLI invocation unless stated otherwise.

## Performance slices

### `75c4992` — reuse legacy-wrap scan during artifact parsing

**Hot path.** Nested block and inline parsing repeatedly rescanned every line of
the same artifact to determine whether legacy wrap markers were present.

**Change.** Compute the legacy-wrap mode once per artifact and pass it through
Plan, Epic, Phase, and Task parsing. Skip the marker regex for lines that cannot
end in a marker.

**Evidence.** On the 66-artifact fixture, a single CPU-profiled CLI run changed
from 1.13 s to 0.33 s (**3.42×**). The marker regex accounted for 640.7 ms and
431 profiler samples before the change and was absent afterward. Total sampled
CPU fell from 1,092.8 ms to 295.9 ms (**3.69×**). A regression test reduced
marker-regex executions for its Phase artifact from 26 to 2.

**Limit.** The CLI wall comparison is one run per revision, not a repeated
median. Treat 3.42× as an initial result until the matched packaged-entry
benchmark below is complete. Formatter output and diagnostics are unchanged.

### `abd3490` — reduce workflow import normalization copies

**Hot path.** Import validation traversed and copied each file entry multiple
times before repository checking.

**Change.** Use `Schema.is` for the CLI envelope, then validate paths, snapshot
values, and deduplicate entries in one pass. Direct service callers retain path
validation.

**Evidence.** A synthetic 10,000-entry, 3.02 MB envelope measured 4.20 ms before
and 3.50 ms after (**1.20×**, 16.7% less time). Focused tests cover malformed
CLI entries and getters read once before writes.

**Limit.** These are noisy decode/normalization timings, not end-to-end import
latencies. The full repository import route still needs a matched CLI benchmark.

### `fecebef` — filter task queries before sorting

**Hot path.** Filtered task lists and ordinary task `show` sorted every task
before using only the matching records.

**Change.** Filter before sorting lists; sort only matching records for
non-tree `show`. Tree queries keep full sorting to preserve child order and
stable duplicate selection.

**Evidence.** The 1,025-task baseline profile sampled about 7.5 ms in natural-ID
comparison across 40 filtered lists (0.19 ms per list), and 10.5 ms across 40
non-tree shows (0.26 ms per show). Regression tests verify reduced sort inputs,
ordering, and duplicate-ID rejection.

**Limit.** These numbers identify removable sort work, not a before/after CLI
speedup. Repository admission dominated the same profile. Matched route timing
is pending.

### `49441be` — avoid duplicate link graph validation

**Hot path.** Native workflow link writes performed an intermediate graph pass
between captured-repository admission and final proposal admission.

**Change.** Skip only that intermediate graph pass when the request contains no
fenced Markdown Specs. Keep captured-repository and final proposal checks;
fenced Markdown Specs still receive candidate validation.

**Evidence.** The pre-change instrumented route was about 1.78 s: captured
admission sampled about 0.85 s, proposal validation 0.07 s, and final admission
0.81 s. The regression observes one candidate graph pass before and zero after;
the Markdown regression still observes one.

**Limit.** Those stage figures come from a single profile, not a matched wall-time
comparison. Transaction freshness, snapshot, rollback, and repository-admission
checks remain in place. Matched link-route timing is pending.

### `dff0a03` — render only selected format candidates

**Hot path.** Targeted format requests rendered every repository candidate before
selecting the requested artifact.

**Change.** Validate unselected artifacts through parse-only paths, preserve the
same repository-wide diagnostics, and render only the selected candidate.

**Evidence.** Focused tests assert full-versus-targeted diagnostic equality and
selection behavior. A matched end-to-end timing for targeted format check/write
is pending.

## Startup investigation

The CLI statically imports Effect, the application service, and every command
family before parsing root `--help` or `--version`. The application service
imports parser, formatter, schema, query, and mutation modules; the parser also
creates Langium services during module initialization. Root help and version do
not perform repository I/O, so this import and construction work is avoidable.

An earlier revision measured root help/version around 153 ms, but that is not a
same-revision Node startup floor. The matched profile for packed entries at
`28c6ebe` and the current revision, plus a fast-path prototype, is in progress.
No 10× cold-start claim is made until those measurements finish.

## Matched benchmark results

Pending the paired 111-route run on the packed production entry for pre-optimization
`28c6ebe` and the integrated current revision. That run will record medians,
output/status parity, and deltas for formatter, query, data, mutation, and other
CLI routes. Do not use comparisons against older revision `bd8df74` as evidence
for these performance slices.
