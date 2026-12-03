import json
import unittest

from validate_promise_aggregate_errors import ERRORS, observables


def fixture_lines():
    encoded = lambda value: json.dumps(value).encode()
    lines = [b"\t".join([b"OBS", b"promise.aggregate.error", b"5",
                        encoded(name), encoded(kind), b"2", b"false", encoded("example")])
             for name, kind in sorted(ERRORS)]
    return lines + [b'OBS\tpromise.aggregate.valid\t3\ttrue\t{}\t{}',
                    b'COVERED\tpromise/lib/init.lua', b'DONE']


class PromiseAggregateObservationsTest(unittest.TestCase):
    def check(self, rows):
        observables(b"\n".join(rows))

    def test_exact_cases(self):
        self.check(fixture_lines())

    def test_missing_or_duplicate_diagnostic(self):
        rows = fixture_lines()
        for mutation in (rows[1:], rows[:1] + rows):
            with self.assertRaises(ValueError):
                self.check(mutation)

    def test_rejects_wrong_arity_and_success_flag(self):
        for old, new in ((b"\t2\t", b"\t3\t"), (b"\tfalse\t", b"\ttrue\t")):
            rows = fixture_lines()
            rows[0] = rows[0].replace(old, new)
            with self.assertRaises(ValueError):
                self.check(rows)

    def test_rejects_nonstring_or_unexpected_coverage(self):
        rows = fixture_lines()
        rows[0] = rows[0].replace(b'"example"', b'42')
        with self.assertRaises(ValueError):
            self.check(rows)
        rows = fixture_lines()
        rows[-2] = b'COVERED\tpromise/lib/init.spec.lua'
        with self.assertRaises(ValueError):
            self.check(rows)
