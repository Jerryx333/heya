package features

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// A feature (internal/features/<name>) may import only this package, mygo
// and the standard library: never the chat, tasks or app state, nor a library
// of its own. Outside the features, only the registry in ui_apps.go may name
// a feature's package. Tests aren't built into the App and may fake the Mac's
// errors. The Mac's take on scripts/feature-boundary.ts.
func TestBoundary(t *testing.T) {
	const module = "heya/apps/desktop/"
	imports := func(file string) []string {
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, spec := range f.Imports {
			path, _ := strconv.Unquote(spec.Path.Value)
			out = append(out, path)
		}
		return out
	}
	allowed := func(imp string) bool {
		first, _, _ := strings.Cut(imp, "/")
		return !strings.Contains(first, ".") && !strings.HasPrefix(imp, "heya/") || // the standard library
			imp == "github.com/egoist/mygo" || strings.HasPrefix(imp, "github.com/egoist/mygo/") ||
			imp == module+"internal/features"
	}
	features, err := filepath.Abs(".")
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(features, "..", "..")
	checked := 0
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if name := d.Name(); path != root && (strings.HasPrefix(name, ".") || name == "testdata" || name == "resources") {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		checked++
		rel, _ := filepath.Rel(features, path)
		inFeature := !strings.HasPrefix(rel, "..") && strings.Contains(rel, string(filepath.Separator))
		for _, imp := range imports(path) {
			switch {
			case inFeature && !allowed(imp):
				t.Errorf("%s imports %s: a feature uses only internal/features, mygo and the standard library", rel, imp)
			case !inFeature && strings.HasPrefix(imp, module+"internal/features/") &&
				filepath.Clean(path) != filepath.Join(root, "ui_apps.go"):
				t.Errorf("%s imports %s: only the registry in ui_apps.go names a feature", path, imp)
			}
		}
		return nil
	})
	if err != nil || checked < 20 {
		t.Fatal(checked, err)
	}
}
