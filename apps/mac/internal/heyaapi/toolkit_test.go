package heyaapi

import (
	"context"
	"io"
	"net/http"
	"reflect"
	"testing"
)

func TestToolkit(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	empty := false
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	c.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		if r.Method+" "+r.URL.RequestURI() != "GET /api/toolkit" {
			t.Errorf("%s %s", r.Method, r.URL.RequestURI())
		}
		if empty {
			io.WriteString(w, `{"checkedAt":null,"machines":[],"tools":[]}`)
			return
		}
		io.WriteString(w, `{"checkedAt":1793800000000,"machines":[{"name":"example-mac-a","checkedAt":1793800000000,"manager":"0.15.5"},`+
			`{"name":"example-mac-b","checkedAt":null,"triedAt":1793800000000,"error":"unreachable"}],"tools":[`+
			`{"name":"chrome-use","cells":{"example-mac-a":{"version":"1.5.280","state":"behind","latest":"1.5.281"}}},`+
			`{"name":"sample-device","cells":{"example-mac-a":{"version":"0.27.39","state":"pinned","pinned":"fork 构建","fork":{"state":"behind","behind":3,"latest":"aaaabbbbcccc"}}}},`+
			`{"name":"sample-profile","cells":{"example-mac-a":{"version":null,"state":"manual","note":"no upgrade command"}}}]}`)
	})}}
	got, err := c.Toolkit(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := Toolkit{CheckedAt: 1793800000000, Machines: []ToolkitMachine{
		{Name: "example-mac-a", CheckedAt: 1793800000000, Manager: "0.15.5"},
		{Name: "example-mac-b", TriedAt: 1793800000000, Error: "unreachable"}},
		Tools: []ToolkitTool{
			{Name: "chrome-use", Cells: map[string]ToolkitCell{"example-mac-a": {Version: "1.5.280", State: "behind", Latest: "1.5.281"}}},
			{Name: "sample-device", Cells: map[string]ToolkitCell{"example-mac-a": {Version: "0.27.39", State: "pinned", Pinned: "fork 构建", Fork: &ToolkitFork{State: "behind", Behind: 3, Latest: "aaaabbbbcccc"}}}},
			{Name: "sample-profile", Cells: map[string]ToolkitCell{"example-mac-a": {State: "manual", Note: "no upgrade command"}}}}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	if got.Upgrades() != 2 {
		t.Fatal(got.Upgrades())
	}
	empty = true
	if got, err := c.Toolkit(context.Background()); err != nil || got.CheckedAt != 0 || len(got.Tools) != 0 {
		t.Fatal(got, err)
	}
}
