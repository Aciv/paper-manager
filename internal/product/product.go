// Package product reads application identity from the root product.json asset.
package product

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode"

	assets "paperMaster"
)

type Metadata struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	Version     string `json:"version"`
	License     string `json:"license"`
}

var current = mustDecode(assets.ProductMetadataJSON())

// Info returns a value copy so callers cannot mutate shared product metadata.
func Info() Metadata { return current }

func mustDecode(raw string) Metadata {
	info, err := decode(raw)
	if err != nil {
		panic(fmt.Sprintf("invalid embedded product.json: %v", err))
	}
	return info
}

func decode(raw string) (Metadata, error) {
	var info Metadata
	if err := json.Unmarshal([]byte(raw), &info); err != nil {
		return info, err
	}
	if !regexp.MustCompile(`^[a-z][a-z0-9-]{1,63}$`).MatchString(info.ID) ||
		!regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`).MatchString(info.Version) {
		return info, fmt.Errorf("id or version is invalid")
	}
	for _, value := range []string{info.DisplayName, info.License} {
		if strings.TrimSpace(value) == "" || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return info, fmt.Errorf("display_name and license must contain nonempty text without control characters")
		}
	}
	return info, nil
}
