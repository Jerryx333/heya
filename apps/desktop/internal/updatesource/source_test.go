package updatesource

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
)

// server serves files under /dl/heya and counts the requests of each path.
type server struct {
	*httptest.Server
	mu    sync.Mutex
	files map[string][]byte
	hits  map[string]int
}

func newServer(t *testing.T) (*server, *Source) {
	t.Helper()
	s := &server{files: map[string][]byte{}, hits: map[string]int{}}
	s.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.hits[r.URL.Path]++
		data, ok := s.files[r.URL.Path]
		s.mu.Unlock()
		if to, moved := strings.CutPrefix(string(data), "redirect:"); ok && moved {
			http.Redirect(w, r, to, http.StatusFound)
			return
		}
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Write(data)
	}))
	t.Cleanup(s.Close)
	src, err := newMirrored(s.URL+"/dl/heya/", nil, s.Client().Transport)
	if err != nil {
		t.Fatal(err)
	}
	return s, src
}

func (s *server) put(path string, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.files[path] = data
}

func (s *server) hit(path string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hits[path]
}

const manifestPath = "/dl/heya/update-" + runtime.GOOS + "-" + runtime.GOARCH + ".json"

func archiveName(version string) string { return archivePrefix + version + archiveSuffix }

func plist(version string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>Heya</string>
	<key>CFBundleShortVersionString</key>
	<string>` + version + `</string>
	<key>NSHighResolutionCapable</key>
	<true/>
</dict>
</plist>
`
}

// archive is an update archive as mygo writes one, of an App whose
// Info.plist says version, with a megabyte that does not compress after it.
func archive(t *testing.T, info string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	dir := func(name string) {
		if err := tw.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeDir, Mode: 0o755}); err != nil {
			t.Fatal(err)
		}
	}
	file := func(name string, data []byte) {
		if err := tw.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(data))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	dir("Heya.app/")
	dir("Heya.app/Contents/")
	if info != "" {
		file("Heya.app/Contents/Info.plist", []byte(info))
	}
	dir("Heya.app/Contents/MacOS/")
	exe := make([]byte, 1<<20)
	rand.Read(exe)
	file("Heya.app/Contents/MacOS/Heya", exe)
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestManifestNamesTheArchiveOfItsVersionInTheDirectory(t *testing.T) {
	s, src := newServer(t)
	dir := s.URL + "/dl/heya/"
	good := fmt.Sprintf(`{"version":"0.2.1","url":%q,"size":1,"signature":"x"}`, dir+archiveName("0.2.1"))
	s.put(manifestPath, []byte(good))
	body, err := src.Manifest(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(body)
	if string(got) != good {
		t.Fatalf("manifest changed: %s", got)
	}

	for name, manifest := range map[string]string{
		"older archive": fmt.Sprintf(`{"version":"0.2.1","url":%q}`, dir+archiveName("0.2.0")),
		"elsewhere":     fmt.Sprintf(`{"version":"0.2.1","url":%q}`, s.URL+"/other/"+archiveName("0.2.1")),
		"no version":    fmt.Sprintf(`{"url":%q}`, dir+archivePrefix+archiveSuffix),
		// mygo (encoding/json/v2) refuses a name twice and reads only "url":
		// read otherwise, these would pass with the archive mygo does not take.
		"twice":           fmt.Sprintf(`{"version":"0.2.1","url":%q,"url":%q}`, dir+archiveName("0.2.0"), dir+archiveName("0.2.1")),
		"other case":      fmt.Sprintf(`{"version":"0.2.1","url":%q,"URL":%q}`, dir+archiveName("0.2.0"), dir+archiveName("0.2.1")),
		"not json":        `{"version":`,
		"too large":       fmt.Sprintf(`{"version":"0.2.1","url":%q,"notes":%q}`, dir+archiveName("0.2.1"), strings.Repeat("x", maxManifest)),
		"version escapes": fmt.Sprintf(`{"version":"../0.2.1","url":%q}`, s.URL+"/dl/heya/heya-../0.2.1"+archiveSuffix),
	} {
		s.put(manifestPath, []byte(manifest))
		if body, err := src.Manifest(context.Background(), false); err == nil {
			got, _ := io.ReadAll(body)
			// The ones a check of their own catches: mygo would install them.
			if name == "version escapes" {
				if _, err := src.Open(context.Background(), s.URL+"/dl/heya/heya-../0.2.1"+archiveSuffix); err == nil {
					t.Errorf("%s: opened", name)
				}
				continue
			}
			t.Errorf("%s: read %s", name, got)
		}
	}
}

func TestRedirectsAreNotFollowed(t *testing.T) {
	s, src := newServer(t)
	dir := s.URL + "/dl/heya/"
	s.put("/elsewhere.json", []byte(fmt.Sprintf(`{"version":"0.2.1","url":%q}`, dir+archiveName("0.2.1"))))
	s.put(manifestPath, []byte("redirect:/elsewhere.json"))
	if _, err := src.Manifest(context.Background(), false); err == nil || !strings.Contains(err.Error(), "302") {
		t.Fatalf("manifest after a redirect: %v", err)
	}
	s.put("/dl/heya/"+archiveName("0.2.1"), []byte("redirect:http://127.0.0.1:1/x"))
	if _, err := src.Open(context.Background(), dir+archiveName("0.2.1")); err == nil {
		t.Fatal("archive after a redirect")
	}
	if n := s.hit("/elsewhere.json"); n != 0 {
		t.Fatalf("followed the redirect %d times", n)
	}
}

func TestOnlyArchivesAndDeltasOfTheDirectoryOpen(t *testing.T) {
	s, src := newServer(t)
	dir := s.URL + "/dl/heya/"
	for _, u := range []string{
		s.URL + "/dl/" + archiveName("0.2.1"),
		dir + "../" + archiveName("0.2.1"),
		dir + "sub/" + archiveName("0.2.1"),
		dir + archiveName("0.2.1") + "?x=1",
		dir + "notes.txt",
		dir + "Heya.dmg",
		dir + archivePrefix + archiveSuffix,
		"https://example.com/dl/heya/" + archiveName("0.2.1"),
		"http" + strings.TrimPrefix(dir, "https") + archiveName("0.2.1"),
	} {
		if _, err := src.Open(context.Background(), u); err == nil {
			t.Errorf("opened %s", u)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.hits) != 0 {
		t.Fatalf("requested %v", s.hits)
	}
}

func TestDeltaIsAsServed(t *testing.T) {
	s, src := newServer(t)
	name := "heya-0.2.0-to-0.2.1-darwin-arm64.delta"
	s.put("/dl/heya/"+name, []byte("mygo delta 1\nanything"))
	body, err := src.Open(context.Background(), s.URL+"/dl/heya/"+name)
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	if got, err := io.ReadAll(body); err != nil || string(got) != "mygo delta 1\nanything" {
		t.Fatalf("%q %v", got, err)
	}
}

func TestArchiveOfItsVersionIsAsServed(t *testing.T) {
	s, src := newServer(t)
	data := archive(t, plist("0.2.1"))
	s.put("/dl/heya/"+archiveName("0.2.1"), data)
	body, err := src.Open(context.Background(), s.URL+"/dl/heya/"+archiveName("0.2.1"))
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	got, err := io.ReadAll(body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, data) {
		t.Fatalf("read %d bytes, served %d", len(got), len(data))
	}
}

// An older version Heya signed, offered as the new one: the read fails as
// soon as the Info.plist is through, long before the end.
func TestArchiveOfAnotherVersionFails(t *testing.T) {
	s, src := newServer(t)
	data := archive(t, plist("0.2.0"))
	s.put("/dl/heya/"+archiveName("0.2.1"), data)
	body, err := src.Open(context.Background(), s.URL+"/dl/heya/"+archiveName("0.2.1"))
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	n, err := io.Copy(io.Discard, body)
	if err == nil || !strings.Contains(err.Error(), "holds version 0.2.0") {
		t.Fatalf("read %d bytes: %v", n, err)
	}
	if n > int64(len(data))/2 {
		t.Fatalf("failed only after %d of %d bytes", n, len(data))
	}
	// And stays failed.
	if _, err := body.Read(make([]byte, 10)); err == nil {
		t.Fatal("read after the failure")
	}
}

func TestArchiveWithoutItsVersionFails(t *testing.T) {
	for name, data := range map[string][]byte{
		"no Info.plist":  archive(t, ""),
		"no version":     archive(t, strings.Replace(plist("0.2.1"), "CFBundleShortVersionString", "CFBundleVersion", 1)),
		"not an archive": bytes.Repeat([]byte("x"), 1<<16),
	} {
		s, src := newServer(t)
		s.put("/dl/heya/"+archiveName("0.2.1"), data)
		body, err := src.Open(context.Background(), s.URL+"/dl/heya/"+archiveName("0.2.1"))
		if err != nil {
			t.Fatal(err)
		}
		if n, err := io.Copy(io.Discard, body); err == nil {
			t.Errorf("%s: read %d bytes", name, n)
		}
		body.Close()
	}
}

func TestPlistString(t *testing.T) {
	nested := `<plist><dict><key>Inner</key><dict><key>CFBundleShortVersionString</key><string>9.9.9</string></dict>` +
		`<key>Name</key><string>CFBundleShortVersionString</string>` +
		`<key>CFBundleShortVersionString</key><string>0.2.1</string></dict></plist>`
	if got, err := plistString([]byte(nested), "CFBundleShortVersionString"); err != nil || got != "0.2.1" {
		t.Fatalf("%q %v", got, err)
	}
	if got, err := plistString([]byte(`<plist><dict><key>CFBundleShortVersionString</key><integer>3</integer></dict></plist>`), "CFBundleShortVersionString"); err == nil {
		t.Fatalf("not a string: %q", got)
	}
	if got, err := plistString([]byte("bplist00\x00\x01"), "CFBundleShortVersionString"); err == nil {
		t.Fatalf("binary: %q", got)
	}
}

func TestNewTakesOnlyAnHTTPSDirectory(t *testing.T) {
	for _, dir := range []string{"http://example.com/dl/heya", "https:///dl", "https://u:p@example.com/dl", "https://example.com/dl?x=1", "file:///tmp", ""} {
		if _, err := New(dir); err == nil {
			t.Errorf("took %q", dir)
		}
	}
	if s, err := New("https://example.com/dl/heya/"); err != nil || s.dir != "https://example.com/dl/heya" {
		t.Fatalf("%v %v", s, err)
	}
}
