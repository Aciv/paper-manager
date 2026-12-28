package service

import (
	"context"
	"fmt"
	"time"
	"unicode/utf8"

	"paperMaster/internal/sourceindex"
	"paperMaster/internal/types"
)

// readingStructure upgrades old persisted ranges lazily. The cache holds only
// small derived indexes, never full Markdown or block text; no startup scan or
// database rewrite is needed. Every hit first checks the current generation.
func (s *documentReadingService) readingStructure(
	ctx context.Context, id string,
) (types.DocumentReadingStructure, error) {
	if s.structure == nil {
		return types.DocumentReadingStructure{}, fmt.Errorf("document structure service is unavailable")
	}
	base, err := s.structure.GetDocumentReadingStructure(ctx, id)
	if err != nil {
		return base, err
	}
	key := fmt.Sprintf("%s:%d:%s:%d", id, base.RecognitionGeneration, base.Fingerprint, sourceindex.Version)
	s.indexMu.Lock()
	cached, ok := s.indexes[key]
	s.indexMu.Unlock()
	if ok {
		return copyReadingStructure(cached), nil
	}
	flight := s.indexFlights.DoChan(key, func() (any, error) {
		operation, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		markdown, err := s.GetDocumentMarkdown(operation, id)
		if err != nil {
			return base, err
		}
		if markdown.RecognitionGeneration != base.RecognitionGeneration {
			return base, types.ErrSourceSnapshotChanged
		}
		if !utf8.Valid(markdown.Markdown) {
			return base, fmt.Errorf("source Markdown is not valid UTF-8")
		}
		blocks, err := s.repo.ListBlocks(operation, markdown.DocumentID, 0)
		if err != nil {
			return base, err
		}
		manifest, err := s.repo.GetMarkdown(operation, markdown.DocumentID)
		if err != nil {
			return base, err
		}
		if manifest.RecognitionGeneration != base.RecognitionGeneration {
			return base, types.ErrSourceSnapshotChanged
		}
		repaired, cachedReading := sourceindex.Build(base.Outline, string(markdown.Markdown), blocks)
		base.Outline = repaired
		base.ReadingOutline = &cachedReading
		base.ReadingIndexVersion = sourceindex.Version
		base.SourceByteLength = len(markdown.Markdown)
		base.SourceCodepointLength = utf8.RuneCount(markdown.Markdown)
		base.Diagnostics = append(append([]string(nil), base.Diagnostics...), "reading_ranges_rebuilt_from_markdown")
		s.indexMu.Lock()
		if s.indexes == nil || len(s.indexes) >= 128 {
			s.indexes = make(map[string]types.DocumentReadingStructure)
		}
		s.indexes[key] = base
		s.indexMu.Unlock()
		return base, nil
	})
	select {
	case <-ctx.Done():
		return base, ctx.Err()
	case done := <-flight:
		if done.Err != nil {
			return base, done.Err
		}
		return copyReadingStructure(done.Val.(types.DocumentReadingStructure)), nil
	}
}

func copyReadingStructure(s types.DocumentReadingStructure) types.DocumentReadingStructure {
	s.Outline.Sections = append([]types.DocumentOutlineSection(nil), s.Outline.Sections...)
	s.Outline.Diagnostics = append([]string(nil), s.Outline.Diagnostics...)
	s.Diagnostics = append([]string(nil), s.Diagnostics...)
	if s.ReadingOutline != nil {
		outline := *s.ReadingOutline
		outline.Sections = append([]types.DocumentOutlineSection(nil), outline.Sections...)
		outline.Diagnostics = append([]string(nil), outline.Diagnostics...)
		s.ReadingOutline = &outline
	}
	return s
}
