#!/usr/bin/env python3
"""Directional client-process CPU aggregation; inclusive metrics overlap."""
import json
import pathlib

base = pathlib.Path(__file__).resolve().parent
rows = []
for file in sorted(base.glob("*.cpuprofile")):
    profile = json.loads(file.read_text())
    nodes = {node["id"]: node for node in profile["nodes"]}
    parents = {child: node["id"] for node in profile["nodes"] for child in node.get("children", [])}
    metrics = {"moduleCompileSelfMsAllModules": 0, "discoveryInclusiveMs": 0, "checkedSourceInclusiveMs": 0, "taskProjectionSelfMs": 0, "gcSelfMs": 0}
    for node, delta in zip(profile["samples"], profile["timeDeltas"]):
        name = nodes[node]["callFrame"]["functionName"]
        ms = delta / 1000
        if name == "compileSourceTextModule": metrics["moduleCompileSelfMsAllModules"] += ms
        if name == "(garbage collector)": metrics["gcSelfMs"] += ms
        if name in ("parseTaskRecord", "internalPhaseTasks"): metrics["taskProjectionSelfMs"] += ms
        ancestors = set()
        while node in nodes:
            ancestors.add(nodes[node]["callFrame"]["functionName"])
            node = parents.get(node)
        if "discoverRepositoryInternal" in ancestors: metrics["discoveryInclusiveMs"] += ms
        if "checkRepositoryWithSourceSnapshotInternal" in ancestors: metrics["checkedSourceInclusiveMs"] += ms
    rows.append({"file": file.name, **metrics})
(base / "summary.json").write_text(json.dumps(rows, indent=2) + "\n")
print(json.dumps(rows, indent=2))
