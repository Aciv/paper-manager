package types

const (
	DefaultMarkdownChunkBytes = 12 << 10
	MaxMarkdownChunkBytes     = 48 << 10
)

// DocumentMarkdownChunkQuery is an explicitly paginated alternative to the
// legacy full-Markdown and full-section reads. Offsets/cursors are server-owned.
type DocumentMarkdownChunkQuery struct {
	SectionOrdinal     *int   `json:"ordinal,omitempty"`
	Index              string `json:"index,omitempty"`
	MaxBytes           int    `json:"max_bytes,omitempty"`
	Cursor             string `json:"cursor,omitempty"`
	ExpectedGeneration *int64 `json:"expected_generation,omitempty"`
}

type MarkdownSourceHint struct {
	Page    int    `json:"page"`
	BlockID string `json:"block_id"`
	Start   int    `json:"codepoint_start"`
	End     int    `json:"codepoint_end"`
	Href    string `json:"href"`
}

type DocumentMarkdownChunk struct {
	DocumentID            string                  `json:"document_id"`
	RecognitionGeneration int64                   `json:"recognition_generation"`
	ReadingIndexVersion   int                     `json:"reading_index_version"`
	Section               *DocumentOutlineSection `json:"section,omitempty"`
	Index                 string                  `json:"index"`
	Markdown              string                  `json:"markdown"`
	SizeBytes             int                     `json:"size_bytes"`
	ByteStart             int                     `json:"byte_start"`
	ByteEnd               int                     `json:"byte_end"`
	HasMore               bool                    `json:"has_more"`
	NextCursor            string                  `json:"next_cursor,omitempty"`
	RangeKnown            bool                    `json:"range_known"`
	FragmentComplete      bool                    `json:"fragment_complete"`
	SectionComplete       bool                    `json:"section_complete"`
	DocumentComplete      bool                    `json:"document_complete"`
	Sources               []MarkdownSourceHint    `json:"sources"`
	SourcesComplete       bool                    `json:"sources_complete"`
	Diagnostics           []string                `json:"diagnostics,omitempty"`
}
