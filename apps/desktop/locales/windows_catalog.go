package locales

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"time"

	"github.com/egoist/mygo/i18n"
)

//go:embed windows/*.json
var windowsMessages embed.FS

// platformFiles overlays the Windows translations on the normal catalog.
type platformFiles struct{ fs.ReadDirFS }

func (p platformFiles) Open(name string) (fs.File, error) {
	if name != "en.json" && name != "zh-Hans.json" {
		return p.ReadDirFS.Open(name)
	}
	original, err := fs.ReadFile(p.ReadDirFS, name)
	if err != nil {
		return nil, err
	}
	override, err := windowsMessages.ReadFile("windows/" + name)
	if err != nil {
		return nil, err
	}
	var messages, changes map[string]json.RawMessage
	if err := json.Unmarshal(original, &messages); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(override, &changes); err != nil {
		return nil, err
	}
	for key, text := range changes {
		if _, ok := messages[key]; !ok {
			return nil, fmt.Errorf("unknown Windows locale key %s", key)
		}
		messages[key] = text
	}
	merged, err := json.Marshal(messages)
	if err != nil {
		return nil, err
	}
	return &messageFile{Reader: bytes.NewReader(merged), name: name}, nil
}

type messageFile struct {
	*bytes.Reader
	name string
}

func (f *messageFile) Close() error               { return nil }
func (f *messageFile) Stat() (fs.FileInfo, error) { return f, nil }
func (f *messageFile) Name() string               { return f.name }
func (f *messageFile) Mode() fs.FileMode          { return 0444 }
func (f *messageFile) ModTime() time.Time         { return time.Time{} }
func (f *messageFile) IsDir() bool                { return false }
func (f *messageFile) Sys() any                   { return nil }

func windowsCatalog() (*i18n.Catalog, error) {
	return i18n.NewCatalog(platformFiles{files}, "zh-Hans")
}
