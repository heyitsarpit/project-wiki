#!/usr/bin/env python3
"""Recompute recorded evidence; never run CLI tests or benchmarks."""
import csv
import hashlib
import json
import math
import pathlib
import statistics

base = pathlib.Path(__file__).resolve().parent
repo = base.parents[2]
result = json.loads((base / "results.json").read_text())
metadata = result["metadata"]
sha = lambda data: hashlib.sha256(data).hexdigest()
current_runner_sha = sha((repo / "benchmarks/cli/workflow-specd-cli-query-2026-09-30.mjs").read_bytes())
if current_runner_sha != metadata["runnerSha256"]:
    formatting = json.loads((base / "formatting-provenance.json").read_text())
    assert formatting["originalMeasurementRunnerSha256"] == metadata["runnerSha256"]
    assert formatting["currentReproductionRunnerSha256"] == current_runner_sha
    assert sha((base / formatting["originalRunnerArchive"]).read_bytes()) == metadata["runnerSha256"]
    for artifact in formatting["artifacts"]:
        assert sha((repo / artifact["path"]).read_bytes()) == artifact["finalByteSha256"]
raw_files = list((base / "raw").glob("*.json"))
assert len(raw_files) == 540
assert len(result["samples"]) == 540
csv_rows = list(csv.DictReader((base / "samples.csv").open()))
assert len(csv_rows) == 540
raw = {}
for sample, row in zip(result["samples"], csv_rows):
    record = json.loads((base / sample["raw"]).read_text())
    raw[sample["raw"]] = record
    for key, value in sample.items():
        if key not in ("raw",):
            assert record[key] == value, (sample["raw"], key)
    for key in row:
        expected = str(sample[key]).lower() if isinstance(sample[key], bool) else str(sample[key])
        assert row[key] == expected, (sample["raw"], key)
    assert record["exitCode"] == 0 and record["signal"] is None
    assert math.isfinite(record["elapsedMs"]) and record["elapsedMs"] > 0
    assert record["afterInventory"] == metadata["fixtureInventory"]
    assert record["check"] == {"ok": True, "diagnostics": []}
    root = metadata["variants"][record["variant"]]["root"]
    for stream in ("stdout", "stderr"):
        body = record[stream].replace(root, "<ROOT>")
        assert sha(body.encode()) == record["normalized" + stream.capitalize() + "Sha256"]

for name in ("candidateFallback", "candidateDaemon"):
    for path, digest in metadata["variants"][name]["sourceHashes"].items():
        assert sha((repo / path).read_bytes()) == digest, path

for route in result["summaries"]:
    samples = [s for s in result["samples"] if s["route"] == route["route"] and not s["warmup"]]
    assert len(samples) == 54
    for name in metadata["variants"]:
        selected = [s for s in samples if s["variant"] == name]
        times = [s["elapsedMs"] for s in selected]
        assert route["stats"][name] == {"samples": 18, "p50Ms": statistics.median(times), "p95Ms": max(times)}
        assert [sum(s["position"] == i for s in selected) for i in (1, 2, 3)] == [6, 6, 6]
    ratios = {name: [] for name in ("parentOneShot", "candidateFallback")}
    for iteration in range(1, 19):
        pair = sorted([s for s in samples if s["iteration"] == iteration], key=lambda s: s["position"])
        assert [s["variant"] for s in pair] == metadata["orders"][(iteration - 1) % 6]
        bodies = []
        for sample in pair:
            record = raw[sample["raw"]]
            root = metadata["variants"][sample["variant"]]["root"]
            bodies.append((record["stdout"].replace(root, "<ROOT>"), record["stderr"].replace(root, "<ROOT>")))
        assert bodies[0] == bodies[1] == bodies[2]
        daemon = next(s for s in pair if s["variant"] == "candidateDaemon")
        for name in ratios:
            ratios[name].append(next(s for s in pair if s["variant"] == name)["elapsedMs"] / daemon["elapsedMs"])
    for name, values in ratios.items():
        compared = route["comparedTo"][name]
        assert compared["pairedMedianRatio"] == statistics.median(values)
        assert compared["firstHalfPairedMedianRatio"] == statistics.median(values[:9])
        assert compared["secondHalfPairedMedianRatio"] == statistics.median(values[9:])
        assert compared["daemonFasterPairs"] == sum(r > 1 for r in values)
        assert compared["p95Pass"] and compared["gainPass"] and route["gatePass"]

print("PASS: 486 measured + 54 warm records; CSV, full output/file/check parity, source/runner hashes, all metrics and actual 6/6/6 orders recompute.")
