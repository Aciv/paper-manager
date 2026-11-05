package sourceindex

import (
	"strings"
	"testing"
	"unicode/utf8"

	"paperMaster/internal/types"
)

func TestNativeUnknownSuccessorNeverBecomesEOF(t *testing.T) {
	md := "# Method\nmechanism\n# Conclusion\nsummary\n# References\ncitations\n# Appendix A\nextra\n"
	native := types.DocumentOutline{Source: types.DocumentOutlinePDF, Sections: []types.DocumentOutlineSection{
		{Ordinal: 0, Title: "Method", Level: 1, ParentOrdinal: -1, MarkdownCodepointEnd: 999},
		{Ordinal: 1, Title: "Experiments", Level: 1, ParentOrdinal: -1, StartBlockOrdinal: -1},
		{Ordinal: 2, Title: "Conclusion", Level: 1, ParentOrdinal: -1},
	}}
	repaired, reading := Build(native, md, nil)
	if repaired.Sections[0].MarkdownCodepointStart != -1 || repaired.Sections[0].MarkdownCodepointEnd != -1 {
		t.Fatalf("Method swallowed missing Experiments: %+v", repaired.Sections[0])
	}
	end := strings.Index(md, "# References")
	if repaired.Sections[2].MarkdownCodepointEnd != end {
		t.Fatal(repaired.Sections[2])
	}
	if len(reading.Sections) != 4 || Region(reading.Sections[2].Title) != "references" ||
		Region(reading.Sections[3].Title) != "appendix" {
		t.Fatal(reading)
	}
	if native.Sections[0].MarkdownCodepointEnd != 999 {
		t.Fatal("mutated persisted outline")
	}
}

func TestBackmatterBoundsParentsAndChildren(t *testing.T) {
	md := "# Paper\n## Method\n### Component\ncontent\n### REFERENCES\nlist\n## Appendix A\nextra\n### Details\nmore"
	_, outline := Build(types.DocumentOutline{}, md, nil)
	boundary := strings.Index(md, "### REFERENCES")
	for _, i := range []int{0, 1, 2} {
		if outline.Sections[i].MarkdownCodepointEnd != boundary {
			t.Fatalf("%d: %+v", i, outline.Sections[i])
		}
	}
	if outline.Sections[3].ParentOrdinal != -1 || outline.Sections[4].ParentOrdinal != -1 {
		t.Fatal("backmatter retained misleading parent", outline)
	}
	for i, section := range outline.Sections {
		if section.ParentOrdinal >= 0 && section.MarkdownCodepointEnd > outline.Sections[section.ParentOrdinal].MarkdownCodepointEnd {
			t.Fatalf("child %d escaped parent", i)
		}
	}
}

func TestHeadingsIgnoreCodeAndCommentsAndPreserveUnicode(t *testing.T) {
	md := "前言\n\n```md\n# References\n```\n<!--\n# Appendix\n-->\n# **1 方法**\n内容🙂 mentions references\n\n结果\n----\n真实结果\n"
	_, outline := Build(types.DocumentOutline{}, md, nil)
	if len(outline.Sections) != 2 {
		t.Fatal(outline)
	}
	if outline.Sections[0].MarkdownCodepointStart != utf8.RuneCountInString(md[:strings.Index(md, "# **1")]) {
		t.Fatal("byte/codepoint confusion")
	}
	if Region("Our method references prior work") != "body" {
		t.Fatal("prose mistaken for boundary")
	}
}

func TestSingleNativeTitleKeepsOrdinalAndExposesReadingSections(t *testing.T) {
	md := "# Paper\n## Introduction\nintro\n## Method\nmethod\n## Results\nresults\n"
	native := types.DocumentOutline{Sections: []types.DocumentOutlineSection{{
		Ordinal: 0, Title: "Paper", Level: 1, ParentOrdinal: -1, StartX: 12, StartY: 34, StartPage: 1,
	}}}
	repaired, reading := Build(native, md, nil)
	if len(repaired.Sections) != 1 || repaired.Sections[0].Ordinal != 0 || len(reading.Sections) != 4 {
		t.Fatal(repaired, reading)
	}
	if repaired.Sections[0].StartX != 12 || repaired.Sections[0].StartY != 34 {
		t.Fatal("native destination changed")
	}
	_, empty := Build(types.DocumentOutline{}, "plain text", nil)
	if len(empty.Sections) != 0 || empty.Source != types.DocumentOutlineNone {
		t.Fatal(empty)
	}
}

func TestDuplicateTitleIsNotGuessed(t *testing.T) {
	md := "# Method\none\n# Method\ntwo\n"
	native := types.DocumentOutline{Sections: []types.DocumentOutlineSection{{Title: "Method", Level: 1, ParentOrdinal: -1}}}
	repaired, _ := Build(native, md, nil)
	if repaired.Sections[0].MarkdownCodepointStart != -1 {
		t.Fatal("ambiguous match accepted")
	}
}

func TestPlainTextBlockTitlesCanRepairLegacyRanges(t *testing.T) {
	md := "Method\nmechanism\nExperiments\nresults\n"
	a, b, c := 0, strings.Index(md, "Experiments"), len(md)
	page := 1
	blocks := []types.Block{
		{Ordinal: 0, Text: "Method", Location: &types.PDFBlockLocation{PageNumber: &page, MarkdownCodepointStart: &a, MarkdownCodepointEnd: &b}},
		{Ordinal: 1, Text: "Experiments", Location: &types.PDFBlockLocation{PageNumber: &page, MarkdownCodepointStart: &b, MarkdownCodepointEnd: &c}},
	}
	native := types.DocumentOutline{Sections: []types.DocumentOutlineSection{
		{Ordinal: 0, Title: "Method", StartPage: 1, Level: 1, ParentOrdinal: -1},
		{Ordinal: 1, Title: "Experiments", StartPage: 1, Level: 1, ParentOrdinal: -1},
	}}
	repaired, _ := Build(native, md, blocks)
	if repaired.Sections[0].MarkdownCodepointEnd != b || repaired.Sections[0].EndBlockOrdinal != 1 {
		t.Fatal(repaired)
	}
}

func TestFencedCommentAndInvalidClosingFenceDoNotHideHeadings(t *testing.T) {
	for _, md := range []string{
		"```\n<!--\n```\n# Real Heading\n",
		"```\n```go\n# Fake Heading\n```\n# Real Heading\n",
		"~~~\n~~~python\n# Fake Heading\n~~~\n# Real Heading\n",
	} {
		_, outline := Build(types.DocumentOutline{}, md, nil)
		if len(outline.Sections) != 1 || outline.Sections[0].Title != "Real Heading" {
			t.Fatal(outline)
		}
	}
}
