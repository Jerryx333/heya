package heyaapi

import "net/http"

// Language, when set, returns the language the App shows ("zh-Hans", "en");
// every request says it in X-Heya-Lang (not signed), so that heya writes what
// Heya shows as it is, a card's lines or why a task stopped, in it.
// The App sets it once at start; nil in tests.
var Language func() string

// setUnsignedHeaders sets what a request says outside its signature: what it
// accepts, and the language the App shows.
func setUnsignedHeaders(request *http.Request, accept string) {
	if accept != "" {
		request.Header.Set("Accept", accept)
	}
	if Language != nil {
		if tag := Language(); tag != "" {
			request.Header.Set("X-Heya-Lang", tag)
		}
	}
}
