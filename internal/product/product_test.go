package product

import (
	"testing"

	assets "paperMaster"
)

func TestInfoMatchesEmbeddedMetadataAndReturnsACopy(t *testing.T) {
	expected, err := decode(assets.ProductMetadataJSON())
	if err != nil {
		t.Fatal(err)
	}
	actual := Info()
	if actual != expected {
		t.Fatalf("metadata = %#v, want %#v", actual, expected)
	}
	actual.Version = "9.9.9"
	if Info() != expected {
		t.Fatal("caller changed the shared metadata")
	}
}

func TestInfoDoesNotNeedTheSourceDirectory(t *testing.T) {
	expected := Info()
	t.Chdir(t.TempDir())
	if Info() != expected {
		t.Fatal("embedded metadata changed outside the source directory")
	}
}

func TestMetadataAllowsDisplayNameChangesWithoutChangingIdentity(t *testing.T) {
	metadata, err := decode(`{"id":"papers-manager","display_name":"论文管理 & 阅读",` +
		`"version":"9.8.7","license":"MIT"}`)
	if err != nil || metadata.ID != "papers-manager" || metadata.DisplayName != "论文管理 & 阅读" ||
		metadata.Version != "9.8.7" {
		t.Fatalf("metadata = %#v, %v", metadata, err)
	}
	for _, value := range []string{
		`{}`, `{"id":"bad/id","display_name":"Papers","version":"1.0.0","license":"MIT"}`,
		`{"id":"papers","display_name":"","version":"1.0.0","license":"MIT"}`,
		`{"id":"papers","display_name":"A\nB","version":"1.0.0","license":"MIT"}`,
		`{"id":"papers","display_name":"Papers","version":"latest","license":"MIT"}`,
	} {
		if _, err := decode(value); err == nil {
			t.Fatalf("invalid metadata accepted: %s", value)
		}
	}
}
