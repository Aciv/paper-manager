package desktop

import (
	"bytes"
	"strings"
	"testing"

	"paperMaster/internal/product"
)

func TestManagementPageUsesProductMetadata(t *testing.T) {
	var output bytes.Buffer
	info := product.Metadata{ID: "papers-manager", DisplayName: "论文 & <阅读>", Version: "9.8.7", License: "MIT"}
	if err := managementTemplate.Execute(&output, info); err != nil {
		t.Fatal(err)
	}
	body := output.String()
	if !strings.Contains(body, "论文 &amp; &lt;阅读&gt;") || strings.Count(body, "Launcher 9.8.7") != 2 ||
		strings.Contains(body, "Launcher 1.0.0") || strings.Contains(body, "{{.Version}}") {
		t.Fatalf("management page did not render the supplied metadata")
	}
}
