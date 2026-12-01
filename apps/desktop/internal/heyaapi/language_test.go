package heyaapi

import (
	"net/http"
	"testing"
)

// Every request says the language the App shows, once the App has set it.
func TestRequestsSayTheLanguage(t *testing.T) {
	request, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1/api/me", nil)
	setUnsignedHeaders(request, "application/json")
	if got := request.Header.Get("X-Heya-Lang"); got != "" {
		t.Fatalf("no language set, yet %q", got)
	}
	Language = func() string { return "en" }
	t.Cleanup(func() { Language = nil })
	setUnsignedHeaders(request, "")
	if got := request.Header.Get("X-Heya-Lang"); got != "en" {
		t.Fatalf("X-Heya-Lang = %q", got)
	}
	if got := request.Header.Get("Accept"); got != "application/json" {
		t.Fatalf("Accept = %q", got)
	}
}
