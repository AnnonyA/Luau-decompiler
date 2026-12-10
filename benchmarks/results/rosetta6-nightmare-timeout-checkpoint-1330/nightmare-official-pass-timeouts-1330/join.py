"""Compare identical official suite/profile matrices and locate lost passes."""
import collections
import hashlib
import json
from pathlib import Path

e = Path(__file__).resolve().parents[1]
runs = (47746108075, 48222859033)
reports = []
matrices = []
for run in runs:
    raw = (e / f'official-{run}' / 'luvex-nightmare.json').read_bytes()
    r = json.loads(raw)
    reports.append({'run': run, 'sha256': hashlib.sha256(raw).hexdigest(),
                    'score': r['score'], 'suite': r['suite'], 'profiles': r['profiles']})
    table = {}
    for s in r['sections']:
        for row in s['tests']:
            for p, result in zip(r['profiles'], row['results'], strict=True):
                k = s['id'], row['name'], p
                assert k not in table, k
                table[k] = r['letters'][result], row.get('details', {}).get(p)
    matrices.append(table)
a, b = matrices
assert a.keys() == b.keys()
assert reports[0]['suite'] == reports[1]['suite']
assert reports[0]['profiles'] == reports[1]['profiles']

cases = {(r['case'], r['profile']): r
         for r in json.loads((e / 'cases-timeouts-ledger-1310/ledger.json').read_text())['rows']}
lib = json.loads((e / 'libraries-cohort-2110/cohort-summary.json').read_text())
librows = {(r['case'], r['profile']): r for r in lib['rows']}

lost = []
excluded_changes = []
by_section = collections.Counter()
for k in sorted(a):
    s, name, profile = k
    old, new = a[k], b[k]
    if (old[0] == 'unusable') != (new[0] == 'unusable'):
        excluded_changes.append({'section': s, 'case': name, 'profile': profile, 'before': old, 'after': new})
    if old[0] != 'pass' or new[0] == 'pass':
        continue
    row = {'section': s, 'case': name, 'profile': profile, 'new_verdict': new[0], 'new_detail': new[1]}
    by_section[s] += 1
    if s == 'cases':
        p = cases[name, profile]
        assert p['inputs_equal']
        row['serial_evidence'] = {'baseline_engine': p['baseline_engine'], 'candidate_engine': p['candidate_engine'],
                                  'input_hash_multiplicities': p['input_hash_multiplicities'],
                                  'baseline_status': p['baseline']['status'], 'candidate_status': p['candidate']['status']}
    if s == 'libraries':
        p = librows[name, profile]
        row['local_library_evidence'] = {'engine': lib['engine'], 'verdict': p['local_verdict'],
                                         'bytecode_sha256': p['bytecode_sha256']}
    lost.append(row)
print(json.dumps({'official_reports': reports, 'profile_rows_per_report': len(a),
                  'new_passes': sum(a[k][0] != 'pass' and b[k][0] == 'pass' for k in a),
                  'lost_passes': len(lost), 'lost_passes_by_section': by_section,
                  'eligibility_changes': excluded_changes, 'rows': lost}, indent=2))
