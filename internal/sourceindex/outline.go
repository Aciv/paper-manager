// Package sourceindex derives disposable reading ranges from committed source
// Markdown and blocks. Native navigation identities are never reordered.
package sourceindex

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"paperMaster/internal/types"
)

const Version = 1

var (
	atx    = regexp.MustCompile(`^ {0,3}(#{1,6})[\t ]+(.+?)[\t ]*#*[\t ]*$`)
	setext = regexp.MustCompile(`^ {0,3}(=+|-+)[\t ]*$`)
	fence  = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})")
	number = regexp.MustCompile(`^(?:\d+(?:\.\d+)*[.)]?|[a-z][.)])[\t ]+`)
	back   = regexp.MustCompile(`^(references|bibliography|参考文献|appendix|appendices|附录)(?:$|[\t :：.、-]|[一二三四五六七八九十])`)
)

type heading struct {
	title string
	level int
	start int
}

func normalize(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.NewReplacer("**", "", "__", "", "~~", "", "#", "").Replace(s)
	s = number.ReplaceAllString(strings.TrimSpace(s), "")
	return strings.Join(strings.FieldsFunc(s, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}), " ")
}

// Region identifies a structural heading, never an incidental word in prose.
func Region(title string) string {
	s := strings.TrimSpace(strings.NewReplacer("**", "", "__", "").Replace(strings.ToLower(title)))
	s = number.ReplaceAllString(s, "")
	if strings.HasPrefix(s, "附录") {
		return "appendix"
	}
	if strings.HasPrefix(s, "参考文献") {
		return "references"
	}
	match := back.FindStringSubmatch(s)
	if len(match) == 0 {
		return "body"
	}
	if match[1] == "references" || match[1] == "bibliography" || match[1] == "参考文献" {
		return "references"
	}
	return "appendix"
}

func headings(markdown string) ([]heading, bool) {
	var result []heading
	lines := strings.SplitAfter(markdown, "\n")
	offset, marker, markerSize := 0, byte(0), 0
	comment := false
	for i, raw := range lines {
		line := strings.TrimRight(raw, "\r\n")
		start := offset
		offset += utf8.RuneCountInString(raw)
		if marker != 0 {
			if f := fence.FindStringSubmatch(line); f != nil && f[1][0] == marker &&
				len(f[1]) >= markerSize && strings.TrimSpace(line[strings.Index(line, f[1])+len(f[1]):]) == "" {
				marker = 0
			}
			continue
		}
		if comment {
			if strings.Contains(line, "-->") {
				comment = false
			}
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(line), "<!--") {
			comment = !strings.Contains(line, "-->")
			continue
		}
		if f := fence.FindStringSubmatch(line); f != nil {
			rest := line[strings.Index(line, f[1])+len(f[1]):]
			if f[1][0] != '`' || !strings.Contains(rest, "`") {
				marker, markerSize = f[1][0], len(f[1])
			}
			continue
		}
		h := heading{start: start}
		if m := atx.FindStringSubmatch(line); m != nil {
			h.title, h.level = strings.TrimSpace(m[2]), len(m[1])
		} else if i+1 < len(lines) && strings.TrimSpace(line) != "" && !strings.HasPrefix(line, "    ") {
			if m := setext.FindStringSubmatch(strings.TrimRight(lines[i+1], "\r\n")); m != nil {
				h.title, h.level = strings.TrimSpace(line), 2
				if m[1][0] == '=' {
					h.level = 1
				}
			}
		}
		if h.level == 0 {
			continue
		}
		h.title = strings.NewReplacer("**", "", "__", "", "~~", "").Replace(h.title)
		if len(result) == types.MaxDocumentOutlineItems {
			return result, true
		}
		result = append(result, h)
	}
	return result, false
}

// Build repairs native ranges without changing ordinals and returns a separate
// Markdown heading index. The source bytes and persisted outline stay unchanged.
func Build(
	native types.DocumentOutline, markdown string, blocks []types.Block,
) (types.DocumentOutline, types.DocumentOutline) {
	hs, truncated := headings(markdown)
	length := utf8.RuneCountInString(markdown)
	reading := types.DocumentOutline{SchemaVersion: 1, Source: types.DocumentOutlineMarkdown,
		Sections: make([]types.DocumentOutlineSection, 0, len(hs))}
	stack := []int{}
	for i, h := range hs {
		if Region(h.title) != "body" {
			h.level = 1
			hs[i].level = 1
			stack = nil
		}
		for len(stack) > 0 && hs[stack[len(stack)-1]].level >= h.level {
			stack = stack[:len(stack)-1]
		}
		parent := -1
		if len(stack) > 0 {
			parent = stack[len(stack)-1]
		}
		s := types.DocumentOutlineSection{Ordinal: i, Title: h.title, Level: len(stack) + 1,
			ParentOrdinal: parent, StartBlockOrdinal: -1, EndBlockOrdinal: -1,
			MarkdownCodepointStart: h.start, MarkdownCodepointEnd: length}
		for _, next := range hs[i+1:] {
			if next.level <= h.level || Region(next.title) != "body" {
				s.MarkdownCodepointEnd = next.start
				break
			}
		}
		if truncated && s.MarkdownCodepointEnd == length {
			s.MarkdownCodepointStart, s.MarkdownCodepointEnd = -1, -1
		}
		mapBlocks(&s, blocks)
		reading.Sections = append(reading.Sections, s)
		stack = append(stack, i)
	}
	clampParents(reading.Sections)
	if truncated {
		reading.Diagnostics = append(reading.Diagnostics, "reading_index_truncated")
	}
	if len(hs) == 0 {
		reading.Source = types.DocumentOutlineNone
	}
	repaired := native
	repaired.Sections = append([]types.DocumentOutlineSection(nil), native.Sections...)
	repaired.Diagnostics = append([]string(nil), native.Diagnostics...)
	starts := make([]int, len(native.Sections))
	for i, s := range native.Sections {
		starts[i] = -1
		matches, samePage := []int{}, []int{}
		for j, h := range reading.Sections {
			if normalize(h.Title) == normalize(s.Title) {
				matches = append(matches, j)
				if s.StartPage > 0 && h.StartPage == s.StartPage {
					samePage = append(samePage, j)
				}
			}
		}
		if len(samePage) > 0 {
			matches = samePage
		}
		if len(matches) == 1 {
			starts[i] = reading.Sections[matches[0]].MarkdownCodepointStart
		} else if len(matches) == 0 {
			// Some parsers emit headings as plain text blocks. Exact title and
			// native page agreement can still establish a reading boundary.
			var candidates []int
			for _, block := range blocks {
				location := block.Location
				if location == nil || location.PageNumber == nil || location.MarkdownCodepointStart == nil {
					continue
				}
				if s.StartPage != *location.PageNumber {
					continue
				}
				if normalize(block.Text) == normalize(s.Title) {
					candidates = append(candidates, *location.MarkdownCodepointStart)
				}
			}
			if len(candidates) == 1 {
				starts[i] = candidates[0]
			}
		}
	}
	for i := range repaired.Sections {
		s := &repaired.Sections[i]
		s.StartBlockOrdinal, s.EndBlockOrdinal = -1, -1
		s.MarkdownCodepointStart, s.MarkdownCodepointEnd = -1, -1
		if starts[i] < 0 {
			continue
		}
		end := length
		known := !truncated
		for j := i + 1; j < len(repaired.Sections); j++ {
			if repaired.Sections[j].Level <= s.Level {
				end, known = starts[j], starts[j] >= starts[i]
				break
			}
		}
		// A real backmatter heading can shrink a known final body range.
		for _, h := range hs {
			if h.start > starts[i] && Region(h.title) != "body" && known && h.start < end {
				end, known = h.start, true
				break
			}
		}
		if !known {
			continue
		}
		s.MarkdownCodepointStart, s.MarkdownCodepointEnd = starts[i], end
		// Preserve the native destination; only its derived reading range changes.
		x, y, page := s.StartX, s.StartY, s.StartPage
		mapBlocks(s, blocks)
		s.StartX, s.StartY, s.StartPage = x, y, page
	}
	clampParents(repaired.Sections)
	for _, section := range repaired.Sections {
		if section.MarkdownCodepointStart < 0 {
			repaired.Diagnostics = append(repaired.Diagnostics, "native_section_range_unknown")
			break
		}
	}
	fillByteRanges(markdown, repaired.Sections, reading.Sections)
	return repaired, reading
}

func clampParents(sections []types.DocumentOutlineSection) {
	for i := range sections {
		s := &sections[i]
		if s.ParentOrdinal < 0 || s.ParentOrdinal >= i {
			continue
		}
		p := sections[s.ParentOrdinal]
		if p.MarkdownCodepointStart < 0 || s.MarkdownCodepointStart < p.MarkdownCodepointStart ||
			s.MarkdownCodepointStart > p.MarkdownCodepointEnd {
			s.MarkdownCodepointStart, s.MarkdownCodepointEnd = -1, -1
			s.StartBlockOrdinal, s.EndBlockOrdinal = -1, -1
			continue
		}
		if s.MarkdownCodepointEnd > p.MarkdownCodepointEnd {
			s.MarkdownCodepointEnd = p.MarkdownCodepointEnd
			if s.EndBlockOrdinal > p.EndBlockOrdinal {
				s.EndBlockOrdinal = p.EndBlockOrdinal
			}
		}
	}
}

func mapBlocks(s *types.DocumentOutlineSection, blocks []types.Block) {
	for _, b := range blocks {
		l := b.Location
		if l == nil || l.MarkdownCodepointStart == nil || l.MarkdownCodepointEnd == nil {
			continue
		}
		if s.MarkdownCodepointStart < 0 || *l.MarkdownCodepointEnd <= s.MarkdownCodepointStart ||
			*l.MarkdownCodepointStart >= s.MarkdownCodepointEnd {
			continue
		}
		if s.StartBlockOrdinal < 0 {
			s.StartBlockOrdinal = b.Ordinal
			if l.PageNumber != nil {
				s.StartPage = *l.PageNumber
			}
			if l.BBoxX0 != nil {
				s.StartX = *l.BBoxX0
			}
			if l.BBoxY0 != nil {
				s.StartY = *l.BBoxY0
			}
		}
		s.EndBlockOrdinal = b.Ordinal + 1
		if l.PageNumber != nil {
			s.EndPage = *l.PageNumber
		}
		if l.BBoxX1 != nil {
			s.EndX = *l.BBoxX1
		}
		if l.BBoxY1 != nil {
			s.EndY = *l.BBoxY1
		}
	}
}

// fillByteRanges performs one UTF-8 scan for all section endpoints. This keeps
// subsequent chunk reads bounded without retaining the Markdown in the cache.
func fillByteRanges(markdown string, groups ...[]types.DocumentOutlineSection) {
	positions := map[int]int{}
	for _, sections := range groups {
		for _, section := range sections {
			if section.MarkdownCodepointStart >= 0 {
				positions[section.MarkdownCodepointStart] = -1
				positions[section.MarkdownCodepointEnd] = -1
			}
		}
	}
	count := 0
	for offset := range markdown {
		if _, ok := positions[count]; ok {
			positions[count] = offset
		}
		count++
	}
	if _, ok := positions[count]; ok {
		positions[count] = len(markdown)
	}
	for _, sections := range groups {
		for i := range sections {
			s := &sections[i]
			s.MarkdownByteStart, s.MarkdownByteEnd = -1, -1
			if s.MarkdownCodepointStart >= 0 {
				s.MarkdownByteStart = positions[s.MarkdownCodepointStart]
				s.MarkdownByteEnd = positions[s.MarkdownCodepointEnd]
			}
		}
	}
}
