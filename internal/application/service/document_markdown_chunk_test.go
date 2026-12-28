package service

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"

	"paperMaster/internal/types"
	"paperMaster/internal/types/interfaces"
)

type chunkRepo struct {
	interfaces.DocumentRepository
	id                       uuid.UUID
	generation               int64
	blocks                   []types.Block
	lists, queries, lastSize int
	lastQuery                types.DocumentBlockQuery
	replaceAfterQuery        bool
}

func (r *chunkRepo) Get(context.Context, uuid.UUID) (types.Document, error) {
	return types.Document{ID: r.id, SourceState: types.DocumentSourceAvailable}, nil
}
func (r *chunkRepo) GetMarkdown(context.Context, uuid.UUID) (types.DocumentMarkdown, error) {
	return types.DocumentMarkdown{StorageKey: "source.md", RecognitionGeneration: r.generation}, nil
}
func (r *chunkRepo) ListBlocks(context.Context, uuid.UUID, int) ([]types.Block, error) {
	r.lists++
	return r.blocks, nil
}
func (r *chunkRepo) QueryBlocks(_ context.Context, _ uuid.UUID, q types.DocumentBlockQuery) (types.DocumentBlockPage, error) {
	r.queries++
	r.lastQuery = q
	if q.ExpectedGeneration == nil || *q.ExpectedGeneration != r.generation {
		return types.DocumentBlockPage{}, types.ErrSourceSnapshotChanged
	}
	if r.replaceAfterQuery {
		r.generation++
	}
	return types.DocumentBlockPage{RecognitionGeneration: r.generation, Items: r.blocks}, nil
}

type chunkStorage struct {
	interfaces.FileStorage
	content  []byte
	opens    int
	ranges   int
	maxRange int64
}

func (s *chunkStorage) Open(context.Context, string) (io.ReadCloser, error) {
	s.opens++
	return io.NopCloser(bytes.NewReader(s.content)), nil
}

func (s *chunkStorage) OpenRange(_ context.Context, _ string, offset, length int64) (io.ReadCloser, error) {
	s.ranges++
	s.maxRange = max(s.maxRange, length)
	return io.NopCloser(bytes.NewReader(s.content[offset : offset+length])), nil
}

type chunkStructure struct {
	interfaces.DocumentStructureService
	repo    *chunkRepo
	outline types.DocumentOutline
}

func (s *chunkStructure) GetDocumentReadingStructure(context.Context, string) (types.DocumentReadingStructure, error) {
	return types.DocumentReadingStructure{DocumentID: s.repo.id.String(), RecognitionGeneration: s.repo.generation,
		Fingerprint: "fixture", Outline: s.outline}, nil
}

func chunkFixture(markdown string) (*documentReadingService, *chunkRepo) {
	id := uuid.New()
	r := &chunkRepo{id: id, generation: 7}
	a, b, page, w, h, x0, y0, x1, y1 := 0, utf8.RuneCountInString(markdown), 1, 600.0, 800.0, 50.0, 100.0, 550.0, 120.0
	r.blocks = []types.Block{{ID: uuid.New(), DocumentID: id, Ordinal: 0, Location: &types.PDFBlockLocation{
		PageNumber: &page, PageWidth: &w, PageHeight: &h, BBoxX0: &x0, BBoxY0: &y0, BBoxX1: &x1, BBoxY1: &y1,
		MarkdownCodepointStart: &a, MarkdownCodepointEnd: &b,
	}}}
	s := NewDocumentReadingService(r, &chunkStorage{content: []byte(markdown)}, &chunkStructure{repo: r}).(*documentReadingService)
	return s, r
}

func TestMarkdownChunksRoundTripAndSourceHints(t *testing.T) {
	for _, text := range []string{"", "中文🙂", strings.Repeat("中🙂x", 15000), strings.Repeat("段落🙂\n\n", 4000)} {
		s, r := chunkFixture(text)
		for _, budget := range []int{4, 19, types.DefaultMarkdownChunkBytes} {
			if len(text) > 8192 && budget < types.DefaultMarkdownChunkBytes {
				continue
			}
			var joined strings.Builder
			cursor := ""
			previous := 0
			for n := 0; n < 100000; n++ {
				chunk, err := s.GetDocumentMarkdownChunk(context.Background(), r.id.String(), types.DocumentMarkdownChunkQuery{MaxBytes: budget, Cursor: cursor})
				if err != nil {
					t.Fatal(err)
				}
				if !utf8.ValidString(chunk.Markdown) || len(chunk.Markdown) > budget || chunk.ByteStart != previous || !chunk.RangeKnown || !chunk.FragmentComplete {
					t.Fatalf("bad fragment %+v", chunk)
				}
				joined.WriteString(chunk.Markdown)
				previous = chunk.ByteEnd
				if !chunk.HasMore {
					if !chunk.DocumentComplete || chunk.SectionComplete || chunk.NextCursor != "" {
						t.Fatal(chunk)
					}
					break
				}
				if len(chunk.Markdown) == 0 || chunk.NextCursor == cursor {
					t.Fatal("cursor made no progress")
				}
				if len(chunk.Sources) == 0 || !strings.Contains(chunk.Sources[0].Href, "block=") || !strings.Contains(chunk.Sources[0].Href, "rect=") {
					t.Fatal("source hint absent", chunk)
				}
				cursor = chunk.NextCursor
			}
			if joined.String() != text {
				t.Fatalf("round trip mismatch: got %d want %d", joined.Len(), len(text))
			}
		}
		storage := s.storage.(*chunkStorage)
		if storage.opens != 1 || storage.maxRange > types.DefaultMarkdownChunkBytes {
			t.Fatalf("chunk loaded full file: opens=%d max_range=%d", storage.opens, storage.maxRange)
		}
		if r.lists != 1 {
			t.Fatalf("index rebuilt %d times", r.lists)
		}
		if text != "" && (!r.lastQuery.LocationsOnly || r.lastQuery.CodepointRange == nil) {
			t.Fatal("mapping loaded unbounded text")
		}
	}
}

func TestMarkdownChunkScopeAndGenerationFences(t *testing.T) {
	s, r := chunkFixture("# Method\n" + strings.Repeat("文🙂", 100) + "\n# References\nlist\n")
	ctx := context.Background()
	first, err := s.GetDocumentMarkdownChunk(ctx, r.id.String(), types.DocumentMarkdownChunkQuery{MaxBytes: 16})
	if err != nil {
		t.Fatal(err)
	}
	ordinal := 0
	_, err = s.GetDocumentMarkdownChunk(ctx, r.id.String(), types.DocumentMarkdownChunkQuery{SectionOrdinal: &ordinal, Index: "reading", Cursor: first.NextCursor})
	if !errors.Is(err, types.ErrSourceSnapshotChanged) {
		t.Fatalf("cross-scope cursor: %v", err)
	}
	r.generation++
	_, err = s.GetDocumentMarkdownChunk(ctx, r.id.String(), types.DocumentMarkdownChunkQuery{Cursor: first.NextCursor})
	if !errors.Is(err, types.ErrSourceSnapshotChanged) {
		t.Fatalf("stale cursor: %v", err)
	}
	r.replaceAfterQuery = true
	_, err = s.GetDocumentMarkdownChunk(ctx, r.id.String(), types.DocumentMarkdownChunkQuery{})
	if !errors.Is(err, types.ErrSourceSnapshotChanged) {
		t.Fatalf("replacement during query: %v", err)
	}
}

func TestMarkdownChunkSectionBoundariesAndUnknownRanges(t *testing.T) {
	md := "# Method\n机制🙂\n# References\nlist\n# Appendix A\nextra\n"
	s, r := chunkFixture(md)
	ordinal := 0
	chunk, err := s.GetDocumentMarkdownChunk(context.Background(), r.id.String(), types.DocumentMarkdownChunkQuery{Index: "reading", SectionOrdinal: &ordinal})
	if err != nil || !chunk.SectionComplete || chunk.DocumentComplete || strings.Contains(chunk.Markdown, "References") {
		t.Fatal(chunk, err)
	}
	structure := s.structure.(*chunkStructure)
	structure.outline = types.DocumentOutline{Sections: []types.DocumentOutlineSection{{Title: "Missing", Level: 1, ParentOrdinal: -1}}}
	// A new generation invalidates the disposable index cache.
	r.generation++
	chunk, err = s.GetDocumentMarkdownChunk(context.Background(), r.id.String(), types.DocumentMarkdownChunkQuery{SectionOrdinal: &ordinal})
	if err != nil || chunk.RangeKnown || chunk.FragmentComplete || chunk.Markdown != "" || len(chunk.Diagnostics) == 0 {
		t.Fatal(chunk, err)
	}
}

func TestMarkdownChunkInvalidInputsAndCopyIsolation(t *testing.T) {
	s, r := chunkFixture("# Method\n内容\n")
	for _, q := range []types.DocumentMarkdownChunkQuery{{MaxBytes: 1}, {MaxBytes: types.MaxMarkdownChunkBytes + 1}, {Index: "guess"}, {Cursor: "invalid!"}} {
		_, err := s.GetDocumentMarkdownChunk(context.Background(), r.id.String(), q)
		if !errors.Is(err, types.ErrInvalidBlockQuery) {
			t.Fatal(q, err)
		}
	}
	first, err := s.GetDocumentReadingStructure(context.Background(), r.id.String())
	if err != nil {
		t.Fatal(err)
	}
	first.ReadingOutline.Sections[0].Title = "mutated"
	next, err := s.GetDocumentReadingStructure(context.Background(), r.id.String())
	if err != nil || next.ReadingOutline.Sections[0].Title == "mutated" {
		t.Fatal("cache alias", err)
	}
}
