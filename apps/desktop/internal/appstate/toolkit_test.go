package appstate

import (
	"context"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

type fakeToolkit struct {
	toolkit heyaapi.Toolkit
	err     error
	reads   int
}

func (f *fakeAPI) Toolkit(context.Context) (heyaapi.Toolkit, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.toolkit.reads++
	return f.toolkit.toolkit, f.toolkit.err
}

func (f *fakeAPI) Outputs(context.Context) ([]heyaapi.Output, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.outputs.reads++
	return f.outputs.list, f.outputs.err
}

func TestRefreshOutputs(t *testing.T) {
	size := int64(9)
	api := &fakeAPI{outputs: fakeOutputs{list: []heyaapi.Output{{Task: 3, Name: "a.md", Size: &size}}}}
	s := New(Deps{})
	s.api = api
	s.RefreshOutputs(context.Background())
	if view := s.Snapshot().Review; !view.OutputsReady || len(view.Outputs) != 1 || view.OutputsErr != "" {
		t.Fatal(view)
	}
	api.outputs.err = &heyaapi.Error{Status: 404, Code: "not-found"}
	s.RefreshOutputs(context.Background())
	if view := s.Snapshot().Review; len(view.Outputs) != 1 || view.OutputsErr == "" {
		t.Fatal(view)
	}
	// Only heya's own word shows the page: an older heya (no pages) has no such route.
	if (ReviewView{}).HasOutputs() || !(ReviewView{Pages: []string{"outputs"}}).HasOutputs() {
		t.Fatal("HasOutputs")
	}
	api.outputs.err = &heyaapi.Error{Status: 403, Code: "local-only"}
	s.RefreshOutputs(context.Background())
	if !s.Snapshot().Review.Hidden {
		t.Fatal("not hidden after local-only")
	}
}

type fakeOutputs struct {
	list  []heyaapi.Output
	err   error
	reads int
}

func TestRefreshToolkit(t *testing.T) {
	api := &fakeAPI{toolkit: fakeToolkit{toolkit: heyaapi.Toolkit{CheckedAt: 5, Machines: []heyaapi.ToolkitMachine{{Name: "example-mac-a", CheckedAt: 5}}}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshToolkit(ctx)
	if view := s.Snapshot().Review; !view.ToolkitReady || view.Toolkit.CheckedAt != 5 || view.ToolkitErr != "" {
		t.Fatal(view)
	}
	// An older heya: keeps what it had, says why.
	api.toolkit.err = &heyaapi.Error{Status: 404, Code: "not-found"}
	s.RefreshToolkit(ctx)
	if view := s.Snapshot().Review; view.Toolkit.CheckedAt != 5 || view.ToolkitErr != "Heya 还不支持这个，更新到新版后再看" {
		t.Fatal(view)
	}
	// Through the tunnel the Review group hides and is not asked again.
	api.toolkit.err = &heyaapi.Error{Status: 403, Code: "local-only"}
	s.RefreshToolkit(ctx)
	reads := api.toolkit.reads
	s.RefreshToolkit(ctx)
	if view := s.Snapshot().Review; !view.Hidden || api.toolkit.reads != reads {
		t.Fatal(view, api.toolkit.reads)
	}
}
