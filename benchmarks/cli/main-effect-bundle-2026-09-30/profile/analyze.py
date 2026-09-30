"""Aggregate sampled CPU by function and URL without summing overlapping stacks."""
import collections
import csv
import json
import pathlib

root = pathlib.Path(__file__).parent
records = []
for path in sorted(root.glob('*.cpuprofile')):
    profile = json.loads(path.read_text())
    nodes = {node['id']: node for node in profile['nodes']}
    parents = {child: node['id'] for node in profile['nodes'] for child in node.get('children', [])}
    own, inclusive = collections.Counter(), collections.Counter()
    for identifier, delta in zip(profile['samples'], profile['timeDeltas']):
        frame = nodes[identifier]['callFrame']
        own[(frame['functionName'], frame['url'])] += delta
        visited = set()
        while identifier is not None:
            frame = nodes[identifier]['callFrame']
            key = (frame['functionName'], frame['url'])
            if key not in visited:
                inclusive[key] += delta
                visited.add(key)
            identifier = parents.get(identifier)
    metrics = {
        'profileDurationMs': (profile['endTime'] - profile['startTime']) / 1000,
        'moduleCompileSelfMs': sum(value for (name, _), value in own.items() if name == 'compileSourceTextModule') / 1000,
        'gcSelfMs': sum(value for (name, _), value in own.items() if name == '(garbage collector)') / 1000,
        'discoveryInclusiveMs': sum(value for (name, _), value in inclusive.items() if name == 'discoverRepositoryInternal') / 1000,
        'externalEffectSelfMs': sum(value for (_, url), value in own.items() if '/node_modules/' in url and '/effect/' in url) / 1000,
    }
    records.append({'file': path.name, **metrics,
        'topSelf': [{'function': name, 'url': url, 'ms': value / 1000} for (name, url), value in own.most_common(25)],
        'applicationInclusive': [{'function': name, 'url': url, 'ms': value / 1000} for (name, url), value in inclusive.most_common() if '/dist/workflow-cli/' in url][:30]})
(root / 'aggregate-functions.json').write_text(json.dumps(records, indent=2) + '\n')
with (root / 'aggregate-functions.csv').open('w') as output:
    columns = ['file', *metrics]
    writer = csv.DictWriter(output, columns)
    writer.writeheader()
    writer.writerows({key: record[key] for key in columns} for record in records)
for record in records:
    print({key: value for key, value in record.items() if key not in ['topSelf', 'applicationInclusive']})
