package updatesource

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The cn mirror is read first when it is put first: the manifest (which
// still names the archive in the directory the App was built for) and the
// archive come from it. A mirror missing a file falls back to the others.
func TestMirrorFirstThenTheDirectory(t *testing.T) {
	s, _ := newServer(t)
	dir, mirror := s.URL+"/dl/heya", s.URL+"/cn/heya"
	src, err := newMirrored(dir, []string{mirror, dir}, s.Client().Transport)
	if err != nil {
		t.Fatal(err)
	}
	manifest := fmt.Sprintf(`{"version":"0.2.1","url":%q}`, dir+"/"+archiveName("0.2.1"))
	s.put("/cn/heya/update-"+manifestPath[len("/dl/heya/update-"):], []byte(manifest))
	s.put("/cn/heya/"+archiveName("0.2.1"), archive(t, plist("0.2.1")))
	s.put("/dl/heya/x.delta", []byte("delta"))
	body, err := src.Manifest(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	body.Close()
	r, err := src.Open(context.Background(), dir+"/"+archiveName("0.2.1"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(io.Discard, r); err != nil {
		t.Fatal(err)
	}
	r.Close()
	if s.hit("/cn/heya/"+archiveName("0.2.1")) != 1 || s.hit("/dl/heya/"+archiveName("0.2.1")) != 0 {
		t.Fatal("archive not read from the mirror")
	}
	// Not on the mirror: read from the directory.
	r, err = src.Open(context.Background(), dir+"/x.delta")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(r)
	r.Close()
	if string(got) != "delta" || s.hit("/cn/heya/x.delta") != 1 {
		t.Fatalf("delta %q", got)
	}
	// A file outside the directory the App was built for is refused, mirror or not.
	if _, err := src.Open(context.Background(), mirror+"/"+archiveName("0.2.1")); err == nil {
		t.Fatal("mirror URL accepted")
	}
}

// A mirror that is down, or does not answer within the wait, is passed over.
func TestMirrorDownOrSlow(t *testing.T) {
	s, _ := newServer(t)
	dir := s.URL + "/dl/heya"
	manifest := fmt.Sprintf(`{"version":"0.2.1","url":%q}`, dir+"/"+archiveName("0.2.1"))
	s.put(manifestPath, []byte(manifest))
	down := httptest.NewTLSServer(http.NotFoundHandler())
	down.Close()
	release := make(chan struct{})
	slow := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer slow.Close()
	defer close(release)
	for _, first := range []string{down.URL + "/dl/heya", slow.URL + "/dl/heya"} {
		src, err := newMirrored(dir, []string{first, dir}, s.Client().Transport)
		if err != nil {
			t.Fatal(err)
		}
		src.Wait = 300 * time.Millisecond
		start := time.Now()
		body, err := src.Manifest(context.Background(), false)
		if err != nil {
			t.Fatalf("%s: %v", first, err)
		}
		got, _ := io.ReadAll(body)
		body.Close()
		if string(got) != manifest || time.Since(start) > 3*time.Second {
			t.Fatalf("%s: %q after %v", first, got, time.Since(start))
		}
	}
	if _, err := New("http://example.com/dl/heya"); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatal(err)
	}
	if _, err := New("https://example.com/dl/heya", "http://example.com/x"); err == nil {
		t.Fatal("plain http mirror accepted")
	}
}
