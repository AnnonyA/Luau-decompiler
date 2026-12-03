import random
import unittest
from run import similarity


class SimilarityTest(unittest.TestCase):
    def test_special_cases(self):
        self.assertEqual(similarity([], []), 100)
        self.assertEqual(similarity([], ["name"]), 0)
        self.assertEqual(similarity(["x", "y"], ["x", "y"]), 100)
        self.assertEqual(similarity(["x", "y"], ["y", "x"]), 50)

    def test_bit_rows_match_reference_dynamic_program(self):
        rng = random.Random(974)
        for _ in range(500):
            a, b = [[rng.randrange(4) for _ in range(rng.randrange(15))] for _ in range(2)]
            row = [0] * (len(b) + 1)
            for x in a:
                prev = row[:]
                for i, y in enumerate(b):
                    row[i + 1] = prev[i] + 1 if x == y else max(row[i], prev[i + 1])
            target = 200 * row[-1] / (len(a) + len(b)) if a or b else 100
            self.assertEqual(similarity(a, b), target)
