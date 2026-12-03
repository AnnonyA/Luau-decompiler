import unittest

from validate_react_signal import PRIMITIVES, compare_observations


class ReactSignalObservationTests(unittest.TestCase):
    def setUp(self):
        self.trace = b"\n".join(PRIMITIVES) + b"\n"

    def test_requires_the_pinned_upstream_oracles(self):
        incorrect = self.trace.replace(b"20\t70", b"20\t69")
        with self.assertRaisesRegex(ValueError, "original observations"):
            compare_observations(incorrect, incorrect)

    def test_requires_byte_identical_replayed_observations(self):
        compare_observations(self.trace, self.trace)
        with self.assertRaisesRegex(ValueError, "rebuilt observations"):
            compare_observations(self.trace, self.trace.replace(b"throw\t1", b"throw\t0"))
