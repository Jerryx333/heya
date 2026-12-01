package pages

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestPageBoundary(t *testing.T) {
	const module = "heya/apps/desktop/"
	const pages = "internal/pages/"
	allowed := func(path string) bool {
		first, _, _ := strings.Cut(path, "/")
		return (!strings.Contains(first, ".") && first != "heya") ||
			path == "github.com/egoist/mygo" || strings.HasPrefix(path, "github.com/egoist/mygo/") ||
			path == module+"internal/appstate" || path == module+"internal/heyaapi" ||
			path == module+"internal/ui/kit" || path == module+"locales"
	}
	root := filepath.Join("..", "..")
	checked := 0
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			name := entry.Name()
			if path != root && (strings.HasPrefix(name, ".") || name == "testdata" || name == "resources" || name == "build") {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || path == filepath.Join(root, pages, "boundary_test.go") {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		inPage := strings.HasPrefix(rel, pages)
		if inPage {
			checked++
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			imp, _ := strconv.Unquote(spec.Path.Value)
			switch {
			case inPage && !allowed(imp):
				t.Errorf("%s imports %s: a page uses only appstate, heyaapi, kit, locales, mygo and the standard library", rel, imp)
			case strings.HasPrefix(imp, module+pages) && (filepath.Dir(rel) != "." || file.Name.Name != "main"):
				t.Errorf("%s imports %s: only the Mac shell imports pages", rel, imp)
			}
		}
		return nil
	})
	if err != nil || checked == 0 {
		t.Fatal(checked, err)
	}
}
