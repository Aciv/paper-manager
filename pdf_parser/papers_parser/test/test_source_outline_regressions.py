"""Regression cases for native outline mapping and unknown section boundaries."""
import unittest
from types import SimpleNamespace

import document_parser_pb2
from papers_parser.source_outline import select_source_outline


class PDF:
    def __init__(self, toc):
        self.toc = toc

    def get_toc(self, simple=False):
        return self.toc

    def __len__(self):
        return 1

    def __getitem__(self, index):
        return SimpleNamespace(rect=SimpleNamespace(width=600, height=800))


def region(ordinal, text, start, end, x=50, y=100):
    return document_parser_pb2.RecognitionBlock(
        ordinal=ordinal, type="text", text=text, page_number=1,
        page_width=600, page_height=800, bbox_x0=x, bbox_y0=y,
        bbox_x1=x + 200, bbox_y1=y + 20,
        markdown_codepoint_start=start, markdown_codepoint_end=end,
    )


class OutlineBoundaryRegressionTest(unittest.TestCase):
    def test_two_columns_use_title_and_x_not_y_alone(self):
        markdown = "# Method\nmechanism\n# Experiments\nresults\n"
        cut = markdown.index("# Experiments")
        blocks = [region(0, "Method", 0, cut, x=50),
                  region(1, "Experiments", cut, len(markdown), x=320)]
        toc = [[1, "Method", 1, {"to": SimpleNamespace(x=50, y=100)}],
               [1, "Experiments", 1, {"to": SimpleNamespace(x=320, y=100)}]]
        outline = select_source_outline(PDF(toc), markdown, blocks)
        self.assertEqual(outline.sections[0].end_block_ordinal, 1)
        self.assertEqual(outline.sections[1].start_block_ordinal, 1)
        self.assertNotIn("outline_non_monotonic_mapping_dropped", outline.diagnostics)

    def test_unknown_successor_does_not_extend_method_to_eof(self):
        markdown = "# Method\nmechanism\n# Conclusion\nsummary\n"
        cut = markdown.index("# Conclusion")
        blocks = [region(0, "Method", 0, cut),
                  region(1, "Conclusion", cut, len(markdown), y=600)]
        toc = [[1, "Method", 1, {"to": SimpleNamespace(x=50, y=100)}],
               [1, "Experiments", 1, {"to": SimpleNamespace(x=500, y=400)}],
               [1, "Conclusion", 1, {"to": SimpleNamespace(x=50, y=600)}]]
        outline = select_source_outline(PDF(toc), markdown, blocks)
        section = outline.sections[0]
        self.assertEqual((section.start_block_ordinal, section.end_block_ordinal), (-1, -1))
        self.assertEqual((section.markdown_codepoint_start, section.markdown_codepoint_end), (-1, -1))

    def test_references_not_in_native_toc_bound_conclusion(self):
        markdown = "# Conclusion\nsummary\n### **References**\nlist\n# Appendix A\nextra\n"
        boundary = markdown.index("###")
        blocks = [region(0, "Conclusion", 0, boundary),
                  region(1, "References", boundary, len(markdown), y=300)]
        outline = select_source_outline(PDF([[1, "Conclusion", 1, {}]]), markdown, blocks)
        self.assertEqual(outline.sections[0].markdown_codepoint_end, boundary)
        self.assertEqual(outline.sections[0].end_block_ordinal, 1)

    def test_plain_reference_word_does_not_end_section(self):
        markdown = "# Method\nThis method references earlier work.\n"
        blocks = [region(0, "Method", 0, len(markdown))]
        outline = select_source_outline(PDF([]), markdown, blocks)
        self.assertEqual(outline.sections[0].markdown_codepoint_end, len(markdown))

    def test_child_must_stay_within_parent(self):
        markdown = "# Method\n## Preliminary\none\n# Experiments\nresults\n"
        child = markdown.index("##")
        end = markdown.index("# Experiments")
        blocks = [region(0, "Method", 0, child), region(1, "Preliminary", child, end, y=300),
                  region(2, "Experiments", end, len(markdown), y=600)]
        toc = [[1, "Method", 1, {}], [2, "Preliminary", 1, {}], [1, "Experiments", 1, {}]]
        outline = select_source_outline(PDF(toc), markdown, blocks)
        self.assertLessEqual(outline.sections[1].markdown_codepoint_end,
                             outline.sections[0].markdown_codepoint_end)

    def test_fences_and_comments_do_not_invent_or_hide_headings(self):
        for markdown in (
            "```\n<!--\n```\n# Real Heading\n",
            "```\n```go\n# Fake Heading\n```\n# Real Heading\n",
            "<!--\n# Fake Heading\n-->\n# Real Heading\n",
        ):
            with self.subTest(markdown=markdown):
                outline = select_source_outline(PDF([]), markdown, [])
                self.assertEqual([s.title for s in outline.sections], ["Real Heading"])


if __name__ == "__main__":
    unittest.main()
