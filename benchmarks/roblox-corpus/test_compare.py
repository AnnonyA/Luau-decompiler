import copy
import unittest

from compare import compare


class Comparison(unittest.TestCase):
    def setUp(self):
        self.before = {
            "schema": 1, "compiler_commit": "c", "compiler_sha256": "bin",
            "harness_sha256": "h", "upstream": ["p"],
            "rows": [{"project": "p", "file": "f.lua", "profile": "O2g2",
                      "source_sha256": "s", "bytecode_sha256": "b",
                      "status": "roundtrip", "source_similarity": 80}],
            "scenarios": [{"scenario": "p", "profile": "O2g2", "trace_original_sha256": "x",
                           "status": "match", "loaded": ["p/f.lua"]}],
        }
        self.after = copy.deepcopy(self.before)

    def test_compares_matching_inputs_even_when_output_differs(self):
        self.after["rows"][0].update(source_similarity=91, rebuilt_sha256="different")
        result = compare(self.before, self.after)
        self.assertEqual(result["delta_pp"], 11)
        self.assertEqual(len(result["improved"]), 1)
        self.assertEqual(result["behavior_regressions"], [])

    def test_missing_file_cannot_inflate_score(self):
        self.after["rows"] = []
        with self.assertRaisesRegex(ValueError, "inventories"):
            compare(self.before, self.after)

    def test_changed_bytecode_is_not_a_control(self):
        self.after["rows"][0]["bytecode_sha256"] = "new"
        with self.assertRaisesRegex(ValueError, "bytecode_sha256"):
            compare(self.before, self.after)

    def test_behavior_loss_is_separate_from_similarity(self):
        self.after["rows"][0]["source_similarity"] = 100
        self.after["scenarios"][0]["status"] = "trace_mismatch"
        self.assertEqual(compare(self.before, self.after)["behavior_regressions"], [["p", "O2g2"]])


    def test_rejects_different_runtime_only_dependencies(self):
        self.before["runtime_dependencies"] = [{"profile": "O2g2", "bytecode_sha256": "old"}]
        self.after["runtime_dependencies"] = [{"profile": "O2g2", "bytecode_sha256": "new"}]
        with self.assertRaisesRegex(ValueError, "runtime-only dependency"):
            compare(self.before, self.after)
