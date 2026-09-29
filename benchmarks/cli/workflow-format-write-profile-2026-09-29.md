# Workflow format write CPU profiles — 2026-09-29

## Scope

Six profiled CLI runs: three full writes and three targeted writes on the fixed 69-file, 25,746-line fixture. Every run exited 0; full writes formatted 26 files and targeted writes formatted one. The fixture SHA-256 was `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`; the packed `dist/workflow-cli.js` SHA-256 was `5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079`. The capture did not record `git rev-parse HEAD`; a later `nub run build` at `6199851` emitted the same CLI SHA, pinning the profiled artifact to that source state by byte identity.

These are diagnostic profiles, not a before/after benchmark. `--cpu-prof` overhead is included in the wall/resource readings; do not use them as unprofiled CLI latency or claim a speedup from them.

## Profiled process readings

| Route | Runs | Median real | Median user | Median max RSS |
| --- | ---: | ---: | ---: | ---: |
| Full `repair format --write` | 3 | 0.74 s | 0.78 s | 343.7 MB |
| Targeted `repair format --write <path>` | 3 | 0.47 s | 0.62 s | 307.5 MB |

Commands used (each process received a fresh fixture copy):

```sh
node --cpu-prof --cpu-prof-dir=<unique-dir> --cpu-prof-name=<sample>.cpuprofile --cpu-prof-interval=1000 dist/workflow-cli.js repair format --write --root <copy>
node --cpu-prof --cpu-prof-dir=<unique-dir> --cpu-prof-name=<sample>.cpuprofile --cpu-prof-interval=1000 dist/workflow-cli.js repair format --write specs/BenchSpec000A.spec --root <copy>
```

The targeted path is positional; the CLI has no `--path` flag.

## CPU profile findings

Inclusive samples overlap and must not be added together.

| Frame | Full | Targeted |
| --- | ---: | ---: |
| `discoverRepository` | 21.2% | 34.6% |
| `analyzeWorkflowArtifactForDiscovery` / `decodeArtifact` | 20.0% | 32.3% |
| `analyzePhaseTasksArtifact` | 19.6% | 22.9% |
| `parseLayout` | 12.3% | 21.4% |
| `formatPlan` / `formatCandidate` | 10.8% | 11.3% |

The targeted route reparses unselected canonical workflow files in `formatPlan` after repository preflight has already checked the same captured source snapshot. The candidate optimization is to reuse the checked discovery's per-file diagnostics for those unselected `.plan` and `.task` files. Preserve selected rendering, exact diagnostics/source offsets, snapshot/index drift detection, locking, and full proposed-repository validation. This candidate affects targeted writes only; these profiles do not establish its speedup.

## Raw profiles

The six V8 profiles and their checksums are in this directory:

- [full-1.cpuprofile](profiles/workflow-format-write-2026-09-29/full-1.cpuprofile)
- [full-2.cpuprofile](profiles/workflow-format-write-2026-09-29/full-2.cpuprofile)
- [full-3.cpuprofile](profiles/workflow-format-write-2026-09-29/full-3.cpuprofile)
- [scoped-1.cpuprofile](profiles/workflow-format-write-2026-09-29/scoped-1.cpuprofile)
- [scoped-2.cpuprofile](profiles/workflow-format-write-2026-09-29/scoped-2.cpuprofile)
- [scoped-3.cpuprofile](profiles/workflow-format-write-2026-09-29/scoped-3.cpuprofile)
- [SHA256SUMS](profiles/workflow-format-write-2026-09-29/SHA256SUMS)
