# Read-only query batch benchmark

The typed `query.batch` protocol operation runs many read-only queries against one fresh, validated repository snapshot. This benchmark compares that path with launching the CLI once per query.

| Workload                                     | Median total | Median per query |
| -------------------------------------------- | -----------: | ---------------: |
| 20 standalone `query.show` requests          | 5,114.424 ms |       255.721 ms |
| One `query.batch` with 20 `query.show` items |   260.567 ms |        13.028 ms |

The measured workload is **19.63× faster** with batching. Three alternating wall-clock samples were collected after one warmup. Every nested batch response deep-equals its standalone response, including request IDs and operation errors. The fixture SHA-256 is `ea45d8163026b0a07ffe553a7d9815934dcf9c1ea2c89971a19ad092507d6607`.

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
