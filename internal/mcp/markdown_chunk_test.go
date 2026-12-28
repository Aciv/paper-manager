package mcp

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	"paperMaster/internal/config"
	"paperMaster/internal/types"
	"paperMaster/internal/types/interfaces"
)

type chunkToolReader struct {
	interfaces.DocumentReadingService
	query types.DocumentMarkdownChunkQuery
	calls int
}

func (r *chunkToolReader) GetDocumentMarkdownChunk(
	_ context.Context, id string, q types.DocumentMarkdownChunkQuery,
) (types.DocumentMarkdownChunk, error) {
	r.query = q
	r.calls++
	return types.DocumentMarkdownChunk{DocumentID: id, Markdown: "中文🙂", SizeBytes: 10,
		HasMore: true, NextCursor: "server-cursor", RangeKnown: true, FragmentComplete: true,
		RecognitionGeneration: 7, ReadingIndexVersion: 1}, nil
}

func TestMarkdownChunkToolsSDK(t *testing.T) {
	reader := &chunkToolReader{}
	server, err := NewToolServer(config.Config{MCPAddress: "127.0.0.1:8090"}, nil, reader, nil, nil, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	client := connectTestClient(t, server)
	id := uuid.NewString()
	for _, test := range []struct {
		name    string
		args    map[string]any
		section bool
	}{
		{"papers_manager_document_read_markdown", map[string]any{"document_id": id, "mode": "chunk", "max_bytes": 64, "expected_generation": 7}, false},
		{"papers_manager_document_read_section", map[string]any{"document_id": id, "mode": "markdown_chunk", "ordinal": 2, "index": "reading", "cursor": "opaque", "max_bytes": 32}, true},
	} {
		result := callTool(t, client, test.name, test.args)
		var envelope struct {
			OK   bool                        `json:"ok"`
			Data types.DocumentMarkdownChunk `json:"data"`
		}
		if err := json.Unmarshal([]byte(resultText(t, result)), &envelope); err != nil {
			t.Fatal(err)
		}
		if result.IsError || !envelope.OK || envelope.Data.NextCursor != "server-cursor" || !envelope.Data.HasMore {
			t.Fatal(resultText(t, result))
		}
		if test.section && (reader.query.SectionOrdinal == nil || *reader.query.SectionOrdinal != 2 || reader.query.Index != "reading") {
			t.Fatal(reader.query)
		}
	}
	before := reader.calls
	for _, args := range []map[string]any{
		{"document_id": id, "mode": "chunk", "max_bytes": 49153},
		{"document_id": id, "mode": "chunk", "max_bytes": 0},
		{"document_id": id, "mode": "chunk", "cursor": 32},
		{"document_id": id, "mode": "full", "max_bytes": 12},
	} {
		result := callTool(t, client, "papers_manager_document_read_markdown", args)
		if !result.IsError {
			t.Fatal("invalid query accepted", args)
		}
	}
	if reader.calls != before {
		t.Fatal("invalid args reached reader")
	}
}
