# Workspace update profile

- Source base: `3db36635ac93c226af76ce7c281ef7f22735ccf8`; candidate source SHA-256: `a2eddff4550a2a00e803a5d438a1f0b26407d4bc9f17f34f82baf303f14e3a2f`.
- Workload: 400 sequential changes to `workflow/plans/BenchPlan.plan` in the committed 69-file fixture.
- Capture: Node inspector CPU profile, 2.074 s sampled duration, 1,405 samples; raw data is `incremental-updates-final.cpuprofile`.

| Sampled function                 | Share |
| -------------------------------- | ----: |
| `freezeTree`                     |  7.9% |
| Garbage collection               |  7.8% |
| Idle                             |  7.5% |
| Langium hidden-node construction |  6.5% |
| Plan parsing                     |  5.7% |
| Codec model copy                 |  3.8% |
| Workspace index update           |  3.4% |

The profile does not show full repository discovery, full reference validation, or whole-graph cycle validation among its sampled hotspots. Public recomputation counters establish the changed-path closure; this CPU profile only characterizes the sampled workload and includes profiler overhead. No CPU-bound parallel work was indicated.
