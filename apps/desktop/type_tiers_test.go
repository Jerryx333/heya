package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// TestTypeTiers: a text's size is one of the seven (fontCaption … fontNumber),
// not a number of its own ( 统一设计稿「7 档字号」). Icons and the
// spinner keep their own sizes: they are not text.
func TestTypeTiers(t *testing.T) {
	files, err := filepath.Glob("*.go") // the app's own files; English has its own look
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"internal/ui/kit", "internal/pages"} {
		err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
			if err == nil && !entry.IsDir() && strings.HasSuffix(path, ".go") {
				files = append(files, path)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	sizes := []*regexp.Regexp{
		regexp.MustCompile(`FontSize\([0-9]`),
		regexp.MustCompile(`ui\.(Span|Font)\{[^}]*Size: *[0-9]`), // a span's or a measured font's size
		regexp.MustCompile(`\.Size = *[0-9]`),
	}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(data), "\n")
		for i, line := range lines {
			for _, size := range sizes {
				at := size.FindStringIndex(line)
				if at == nil {
					continue
				}
				before := line[:at[0]]
				glyph := strings.Contains(before, "Icon(") || strings.Contains(before, "spinner")
				// A chain that goes on from an icon on the line above.
				if !glyph && i > 0 && strings.HasPrefix(strings.TrimSpace(line), ".") && strings.TrimSpace(before) == "" {
					above := strings.TrimSpace(lines[i-1])
					glyph = strings.HasSuffix(above, ".") || strings.HasSuffix(above, ")")
					glyph = glyph && (strings.Contains(above, "Icon(") || strings.Contains(above, "spinner"))
				}
				if !glyph {
					t.Errorf("%s:%d: a text's size is one of the seven tiers (fontCaption … fontNumber): %s", file, i+1, strings.TrimSpace(line))
				}
			}
		}
	}
}
