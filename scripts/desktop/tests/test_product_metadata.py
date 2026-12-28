"""The root product file is the only editable source of product metadata."""
import json
from pathlib import Path
import tempfile
import unittest

from desktop_bundle import load_product, render_user_guide
from build_desktop_bundle import validate_web_metadata
from prepare_release import release_notes


class ProductMetadataTests(unittest.TestCase):
    def test_root_metadata_and_derived_outputs_follow_name_and_version(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            product = {"id": "papers-manager", "display_name": "论文阅读器", "version": "9.8.7", "license": "MIT"}
            (root / "product.json").write_text(json.dumps(product), encoding="utf-8")
            self.assertEqual(load_product(root), product)
            guide = root / "guide.md"
            guide.write_text("# {{display_name}} {{version}}\n", encoding="utf-8")
            self.assertEqual(render_user_guide(guide, product), "# 论文阅读器 9.8.7\n")
            (root / "9.8.7.md").write_text("# Previous name 9.8.7\n\n更新内容。\n", encoding="utf-8")
            self.assertTrue(release_notes(root, "9.8.7", product["display_name"]).startswith("# 论文阅读器 9.8.7\n"))
            validate_web_metadata(root, product)
            product["version"] = "9.8.8"
            with self.assertRaisesRegex(ValueError, "rebuild"):
                validate_web_metadata(root, product)

    def test_missing_or_invalid_metadata_does_not_fall_back_to_a_fixed_version(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.assertRaises(FileNotFoundError):
                load_product(root)
            with self.assertRaisesRegex(ValueError, "rebuild"):
                validate_web_metadata(root, {})
            (root / "product.json").write_text('{"version":"1.0.0"}', encoding="utf-8")
            with self.assertRaises(ValueError):
                load_product(root)
