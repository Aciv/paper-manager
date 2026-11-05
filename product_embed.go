// Package papermaster exposes repository-level build assets. Product parsing
// and application behavior belong to internal/product.
package papermaster

import _ "embed"

//go:embed product.json
var productMetadataJSON string

// ProductMetadataJSON returns the metadata embedded in this executable. Runtime
// consumers do not need a source checkout or a writable product file.
func ProductMetadataJSON() string { return productMetadataJSON }
