# Read-only query batch benchmark

The typed `query.batch` protocol operation runs many read-only queries against one fresh, validated repository snapshot. This benchmark compares that path with launching the CLI once per query.

| Workload                                     | Median total | Median per query |
| -------------------------------------------- | -----------: | ---------------: |
| 20 standalone `query.show` requests          | 5,111.469 ms |       255.573 ms |
| One `query.batch` with 20 `query.show` items |   262.755 ms |        13.138 ms |

The measured workload is **19.45× faster** with batching. Before timing, the driver warms each of the 20 standalone queries once and the batch once. It then collects three alternating wall-clock samples. Every nested batch response deep-equals its standalone response, including request IDs and operation errors.

The recorded source revision is `459de88c71d8d4fdf4d85d5bff22f01038ad5a93`; the runtime was Node `v24.21.0` on `darwin arm64`. The measured CLI entry SHA-256 is `5d9ff6651989748249db2f48b3ff3c42b28e135241824890365e2de135404618`.

The query-artifact SHA-256 is `ea45d8163026b0a07ffe553a7d9815934dcf9c1ea2c89971a19ad092507d6607`; it hashes 67 paths: `spec.index` and `.plan`, `.task`, and `.spec` files under `workflow/` and `specs/`. It excludes `.workflow-benchmark/manifest.json` and `.workflow-benchmark/generated-by.txt`. The separate full-fixture SHA-256 is `3f97108e748d54d2a7dca0dc75787372379e9d15ca45711c429802e1dd0b73d9` over all 69 files.

This result applies to repeated reads batched into one CLI invocation. It does not claim a 10× improvement for a single cold command; batching amortizes the Node and CLI startup cost across queries. The machine-readable samples and query references are in [workflow-cli-query-batch.json](workflow-cli-query-batch.json).

Reproduce from a fresh checkout with:

```sh
nub run build
node scripts/bench/cli/generate-large-repo.mjs --root /tmp/workflow-cli-query-batch
node scripts/bench/cli/measure-workflow-query-batch.mjs \
  --root /tmp/workflow-cli-query-batch \
  --output benchmarks/cli/workflow-cli-query-batch.json \
  --queries 20 \
  --repetitions 3
```
