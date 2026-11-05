package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math"

	"net/url"
	"paperMaster/internal/types/interfaces"
	"strconv"
	"strings"
	"unicode/utf8"

	"paperMaster/internal/sourceindex"
	"paperMaster/internal/types"
)

type markdownCursor struct {
	Scope     string `json:"scope"`
	Offset    int    `json:"offset"`
	Codepoint int    `json:"codepoint"`
}

func (s *documentReadingService) GetDocumentMarkdownChunk(
	ctx context.Context, id string, q types.DocumentMarkdownChunkQuery,
) (types.DocumentMarkdownChunk, error) {
	result := types.DocumentMarkdownChunk{Sources: []types.MarkdownSourceHint{}, SourcesComplete: true}
	if q.MaxBytes == 0 {
		q.MaxBytes = types.DefaultMarkdownChunkBytes
	}
	if q.Index == "" {
		q.Index = "source"
	}
	if q.MaxBytes < 4 || q.MaxBytes > types.MaxMarkdownChunkBytes || len(q.Cursor) > 2048 ||
		(q.Index != "source" && q.Index != "reading") ||
		(q.SectionOrdinal != nil && *q.SectionOrdinal < 0) {
		return result, types.ErrInvalidBlockQuery
	}
	structure, err := s.GetDocumentReadingStructure(ctx, id)
	if err != nil {
		return result, err
	}
	if q.ExpectedGeneration != nil && *q.ExpectedGeneration != structure.RecognitionGeneration {
		return result, types.ErrSourceSnapshotChanged
	}
	document, err := s.getAvailableDocument(ctx, id)
	if err != nil {
		return result, err
	}
	content, err := s.repo.GetMarkdown(ctx, document.ID)
	if err != nil {
		return result, err
	}
	if content.RecognitionGeneration != structure.RecognitionGeneration {
		return result, types.ErrSourceSnapshotChanged
	}
	result.DocumentID = document.ID.String()
	result.RecognitionGeneration = content.RecognitionGeneration
	result.ReadingIndexVersion = sourceindex.Version
	result.Index = q.Index
	start, end := 0, structure.SourceByteLength
	codepointStart, codepointEnd := 0, structure.SourceCodepointLength
	ordinal := -1
	if q.SectionOrdinal != nil {
		ordinal = *q.SectionOrdinal
		outline := &structure.Outline
		if q.Index == "reading" {
			outline = structure.ReadingOutline
		}
		if outline == nil {
			return result, types.ErrSourceRangeUnavailable
		}
		for _, item := range outline.Sections {
			if item.Ordinal == ordinal {
				copy := item
				result.Section = &copy
				break
			}
		}
		if result.Section == nil {
			return result, types.ErrInvalidBlockQuery
		}
		a, b := result.Section.MarkdownCodepointStart, result.Section.MarkdownCodepointEnd
		if a < 0 || b < a {
			if q.Cursor != "" {
				return result, types.ErrSourceSnapshotChanged
			}
			result.SourcesComplete = false
			result.Diagnostics = []string{"section_range_unknown; use reading index or sequential Markdown chunks"}
			return result, nil
		}
		start, end = result.Section.MarkdownByteStart, result.Section.MarkdownByteEnd
		codepointStart, codepointEnd = a, b
		if start < 0 || end < start || end > structure.SourceByteLength {
			return result, types.ErrSourceSnapshotChanged
		}
	}
	result.RangeKnown = true
	scope := fmt.Sprintf("%s:%d:%s:%d:%s:%d:%d:%d", result.DocumentID,
		result.RecognitionGeneration, structure.Fingerprint, sourceindex.Version, q.Index, ordinal, start, end)
	position := start
	codepointPosition := codepointStart
	if q.Cursor != "" {
		raw, err := base64.RawURLEncoding.DecodeString(q.Cursor)
		var cursor markdownCursor
		if err != nil || json.Unmarshal(raw, &cursor) != nil {
			return result, types.ErrInvalidBlockQuery
		}
		if cursor.Scope != scope {
			return result, types.ErrSourceSnapshotChanged
		}
		position, codepointPosition = cursor.Offset, cursor.Codepoint
		if position < start || position > end || codepointPosition < codepointStart || codepointPosition > codepointEnd ||
			position-start < codepointPosition-codepointStart || position-start > 4*(codepointPosition-codepointStart) {
			return result, types.ErrInvalidBlockQuery
		}
	}
	fragment, err := s.readMarkdownFragment(ctx, content.StorageKey, position, end, q.MaxBytes)
	if err != nil {
		return result, err
	}
	stop := position + len(fragment)
	result.Markdown = string(fragment)
	result.SizeBytes, result.ByteStart, result.ByteEnd = stop-position, position, stop
	result.HasMore = stop < end
	result.FragmentComplete = true
	result.SectionComplete = result.Section != nil && !result.HasMore
	result.DocumentComplete = result.Section == nil && !result.HasMore
	if result.HasMore {
		raw, _ := json.Marshal(markdownCursor{Scope: scope, Offset: stop, Codepoint: codepointPosition + utf8.RuneCount(fragment)})
		result.NextCursor = base64.RawURLEncoding.EncodeToString(raw)
	}
	if stop > position {
		a := codepointPosition
		b := a + utf8.RuneCount(fragment)
		page, err := s.repo.QueryBlocks(ctx, document.ID, types.DocumentBlockQuery{
			CodepointRange: &types.BlockRange{Start: a, End: b}, LocationsOnly: true,
			Mode: "blocks", Page: 1, PageSize: 32, ExpectedGeneration: &content.RecognitionGeneration,
		})
		if err != nil {
			return result, err
		}
		if page.RecognitionGeneration != content.RecognitionGeneration {
			return result, types.ErrSourceSnapshotChanged
		}
		result.SourcesComplete = !page.HasMore
		for _, block := range page.Items {
			if hint, ok := markdownHint(block, a, b); ok {
				result.Sources = append(result.Sources, hint)
			} else {
				result.SourcesComplete = false
			}
		}
		if len(result.Sources) == 0 {
			result.SourcesComplete = false
		}
	}
	// Also fence empty fragments, which do not issue a block query.
	manifest, err := s.repo.GetMarkdown(ctx, document.ID)
	if err != nil {
		return result, err
	}
	if manifest.RecognitionGeneration != content.RecognitionGeneration {
		return result, types.ErrSourceSnapshotChanged
	}
	if !result.SourcesComplete {
		result.Diagnostics = append(result.Diagnostics, "source_mapping_incomplete")
	}
	return result, nil
}

// Range-capable storage reads only the requested fragment. Other providers
// stream-discard the prefix with constant memory; neither caches full bodies.
func (s *documentReadingService) readMarkdownFragment(
	ctx context.Context, key string, position, end, budget int,
) ([]byte, error) {
	length := min(budget, end-position)
	if length == 0 {
		return []byte{}, nil
	}
	var reader io.ReadCloser
	var err error
	if ranges, ok := s.storage.(interfaces.FileRangeStorage); ok {
		reader, err = ranges.OpenRange(ctx, key, int64(position), int64(length))
	} else {
		reader, err = s.storage.Open(ctx, key)
		if err == nil {
			if _, skipErr := io.CopyN(io.Discard, reader, int64(position)); skipErr != nil {
				reader.Close()
				return nil, types.ErrSourceSnapshotChanged
			}
		}
	}
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	fragment, err := io.ReadAll(io.LimitReader(reader, int64(length)))
	if err != nil {
		return nil, err
	}
	if len(fragment) != length {
		return nil, types.ErrSourceSnapshotChanged
	}
	cut := len(fragment)
	if position+cut < end {
		for cut > 0 && !utf8.Valid(fragment[:cut]) && len(fragment)-cut < 3 {
			cut--
		}
	}
	fragment = fragment[:cut]
	if !utf8.Valid(fragment) || len(fragment) == 0 {
		return nil, types.ErrSourceSnapshotChanged
	}
	if position+cut < end {
		text := string(fragment)
		boundary, separator := strings.LastIndex(text, "\n\n"), 2
		if crlf := strings.LastIndex(text, "\r\n\r\n"); crlf > boundary {
			boundary, separator = crlf, 4
		}
		if boundary >= cut/2 {
			fragment = fragment[:boundary+separator]
		}
	}
	return fragment, nil
}

func markdownHint(block types.Block, a, b int) (types.MarkdownSourceHint, bool) {
	l := block.Location
	if l == nil || l.PageNumber == nil || *l.PageNumber < 1 || l.MarkdownCodepointStart == nil ||
		l.MarkdownCodepointEnd == nil || block.ID.String() == "00000000-0000-0000-0000-000000000000" {
		return types.MarkdownSourceHint{}, false
	}
	start, end := max(a, *l.MarkdownCodepointStart), min(b, *l.MarkdownCodepointEnd)
	if end <= start {
		return types.MarkdownSourceHint{}, false
	}
	values := url.Values{"v": {"1"}, "page": {strconv.Itoa(*l.PageNumber)}, "block": {block.ID.String()}}
	if l.PageWidth != nil && l.PageHeight != nil && *l.PageWidth > 0 && *l.PageHeight > 0 &&
		l.BBoxX0 != nil && l.BBoxY0 != nil && l.BBoxX1 != nil && l.BBoxY1 != nil {
		rect := []float64{*l.BBoxX0 / *l.PageWidth, *l.BBoxY0 / *l.PageHeight,
			*l.BBoxX1 / *l.PageWidth, *l.BBoxY1 / *l.PageHeight}
		valid := rect[0] >= 0 && rect[1] >= 0 && rect[2] <= 1 && rect[3] <= 1 && rect[0] < rect[2] && rect[1] < rect[3]
		parts := make([]string, 4)
		for i, value := range rect {
			valid = valid && !math.IsNaN(value) && !math.IsInf(value, 0)
			parts[i] = strconv.FormatFloat(value, 'g', -1, 64)
		}
		if valid {
			values.Set("rect", strings.Join(parts, ","))
		}
	}
	return types.MarkdownSourceHint{Page: *l.PageNumber, BlockID: block.ID.String(),
		Start: start, End: end, Href: "papers-manager://self/evidence?" + values.Encode()}, true
}
