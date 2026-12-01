package firstrun

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	osexec "os/exec"
	"heya/apps/desktop/locales"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The mirror (decisions): where Claude Code and Codex come
// from when their official address cannot be reached (the case in mainland
// China: claude.ai sends to a "not available in your region" page,
// chatgpt.com times out). It is the npm registry's mirror in China, which
// follows npm by itself, so nothing of ours has to keep up. herdr-core's
// official address answers from China and it is not on npm: it has none.
//
// Nothing the mirror says is trusted. Before anything is installed:
//   - npm's own signature over the package's name, version and integrity
//     must check out with npm's public key, written here (npmKeys);
//   - the download's SHA-512 must be that integrity;
//   - the program must carry its maker's own Apple Developer ID signature
//     (codesign, the team and identifier written here).
// The mirror can withhold or delay a version, not change one; versions
// under floor are refused, so it cannot hand out an old one either.

// DefaultRegistry is the npm mirror.
const DefaultRegistry = "https://registry.npmmirror.com"

// npmKeys are npm's registry signing keys (https://registry.npmjs.org/-/npm/v1/keys,
// 2026-11-10; the one that expired on 2025-01-29 is left out), by keyid.
// npm rotating to a new key makes the mirror fail closed until Heya ships it.
var npmKeys = map[string]string{
	"SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==",
}

// mirror is one agent's package on npm.
type mirror struct {
	pkg, tag string // the package and the dist-tag read
	suffix   string // what follows the version number (Codex: "-darwin-arm64")
	root     string // the directory of the package that is installed
	entry    string // the program, under root
	single   bool   // only the program is kept (Claude Code), not root
	team, id string // the Developer ID team and the identifier it signs with
	maker    string // who that is, for the friend
	floor    string // the oldest version taken
}

// mirrorOf is tool's package for this Mac's arch (Go's name), if it has one.
func mirrorOf(tool Tool, arch string) (mirror, bool) {
	npmArch, triple := "arm64", "aarch64-apple-darwin"
	if arch == "amd64" {
		npmArch, triple = "x64", "x86_64-apple-darwin"
	}
	switch tool.Name {
	case ClaudeCode.Name:
		return mirror{pkg: "@anthropic-ai/claude-code-darwin-" + npmArch, tag: "latest", root: "package", entry: "claude", single: true,
			team: "Q6L2SF6YDW", id: "com.anthropic.claude-code", maker: "Anthropic", floor: "2.1.300"}, true
	case CodexCLI.Name:
		// Codex's platform builds are versions of @openai/codex itself,
		// "0.167.0-darwin-arm64", under the dist-tag "darwin-arm64"; the
		// package's vendor/<triple> is the layout the official installer puts down.
		return mirror{pkg: "@openai/codex", tag: "darwin-" + npmArch, suffix: "-darwin-" + npmArch, root: "package/vendor/" + triple, entry: "bin/codex",
			team: "2DC432GLL2", id: "codex", maker: "OpenAI", floor: "0.160.0"}, true
	}
	return mirror{}, false
}

// checkError is the mirror's download failing a check: never installed,
// never tried again.
type checkError struct{ why string }

func (e *checkError) Error() string { return e.why }

func bad(format string, args ...any) error { return &checkError{fmt.Sprintf(format, args...)} }

// packument is the part of npm's version document read.
type packument struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	Dist    struct {
		Integrity  string `json:"integrity"`
		Tarball    string `json:"tarball"`
		Signatures []struct {
			KeyID string `json:"keyid"`
			Sig   string `json:"sig"`
		} `json:"signatures"`
	} `json:"dist"`
}

var versionCore = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)$`)

// atLeast: version a is at least b (both x.y.z).
func atLeast(a, b string) bool {
	pa, pb := versionCore.FindStringSubmatch(a), versionCore.FindStringSubmatch(b)
	if pa == nil || pb == nil {
		return false
	}
	for i := 1; i <= 3; i++ {
		x, _ := strconv.Atoi(pa[i])
		y, _ := strconv.Atoi(pb[i])
		if x != y {
			return x > y
		}
	}
	return true
}

// verify checks what the mirror says about a version against npm's
// signature, and gives the SHA-512 the download must have.
func (m mirror) verify(doc packument, registry *url.URL) ([]byte, error) {
	if doc.Name != m.pkg {
		return nil, bad("%s", locales.FirstrunMirrorWrongPackage(doc.Name))
	}
	core, ok := strings.CutSuffix(doc.Version, m.suffix)
	if !ok || !versionCore.MatchString(core) {
		return nil, bad("%s", locales.FirstrunMirrorBadVersion(doc.Version))
	}
	if !atLeast(core, m.floor) {
		return nil, bad("%s", locales.FirstrunMirrorOldVersion(core, m.floor))
	}
	digest, ok := strings.CutPrefix(doc.Dist.Integrity, "sha512-")
	want, err := base64.StdEncoding.DecodeString(digest)
	if !ok || err != nil || len(want) != sha512.Size {
		return nil, bad("%s", locales.FirstrunMirrorNoFingerprint())
	}
	message := sha256.Sum256([]byte(doc.Name + "@" + doc.Version + ":" + doc.Dist.Integrity))
	signed := false
	for _, s := range doc.Dist.Signatures {
		der, err := base64.StdEncoding.DecodeString(npmKeys[s.KeyID])
		if err != nil || len(der) == 0 {
			continue
		}
		key, err := x509.ParsePKIXPublicKey(der)
		sig, err2 := base64.StdEncoding.DecodeString(s.Sig)
		if pub, ok := key.(*ecdsa.PublicKey); ok && err == nil && err2 == nil && ecdsa.VerifyASN1(pub, message[:], sig) {
			signed = true
			break
		}
	}
	if !signed {
		return nil, bad("%s", locales.FirstrunMirrorNoSignature())
	}
	// The tarball comes from the mirror itself: it is what npm signed or the
	// check below throws it away, but nothing is fetched from elsewhere.
	tarball, err := url.Parse(doc.Dist.Tarball)
	if err != nil || tarball.Scheme != registry.Scheme || tarball.Host != registry.Host {
		return nil, bad("%s", locales.FirstrunMirrorRedirect(doc.Dist.Tarball))
	}
	return want, nil
}

// mirrorClient: a slow mirror is fine, a silent one is not. A redirect
// stays with the mirror (codex-sol): its scheme, and its host or one
// under the same domain (registry.npmmirror.com sends tarballs to
// cdn.npmmirror.com); elsewhere is a failed check.
var mirrorClient = &http.Client{
	Transport: &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second}).DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != via[0].URL.Scheme || !sameSite(req.URL.Host, via[0].URL.Host) {
			return bad("%s", locales.FirstrunMirrorRedirect(req.URL.Redacted()))
		}
		if len(via) >= 5 {
			return locales.NewError("firstrunTooManyRedirects")
		}
		return nil
	},
}

// sameSite: host is from, or under from's parent domain when that is a
// domain of its own ("npmmirror.com", not "com" or an address).
func sameSite(host, from string) bool {
	if host == from {
		return true
	}
	_, parent, ok := strings.Cut(from, ".")
	if !ok || !strings.Contains(parent, ".") || net.ParseIP(strings.Split(from, ":")[0]) != nil {
		return false
	}
	return strings.HasSuffix(host, "."+parent)
}

func get(ctx context.Context, address string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	resp, err := mirrorClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("%s: %s", address, resp.Status)
	}
	return resp, nil
}

// fromMirror installs tool from the mirror, all checks passed, into the
// layout its official installer uses: Claude Code at
// ~/.local/share/claude/versions/<version>, Codex's package under
// ~/.local/share/heya/codex/<version>; either linked from ~/.local/bin.
func (g *Guide) fromMirror(ctx context.Context, tool Tool, m mirror) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	g.line(locales.Message("firstrunMirrorStarting"))
	registry, err := url.Parse(strings.TrimSuffix(g.o.Registry, "/"))
	if err != nil {
		return err
	}
	resp, err := get(ctx, registry.String()+"/"+m.pkg+"/"+m.tag)
	if err != nil {
		return err
	}
	var doc packument
	err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&doc)
	resp.Body.Close()
	if err != nil {
		return errors.New(locales.FirstrunMirrorVersionUnreadable(err))
	}
	want, err := m.verify(doc, registry)
	if err != nil {
		return err
	}
	share := filepath.Join(g.home, ".local", "share", "heya")
	if err := os.MkdirAll(share, 0o755); err != nil {
		return err
	}
	work, err := os.MkdirTemp(share, ".download-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	archive := filepath.Join(work, "package.tgz")
	if err := g.download(ctx, doc.Dist.Tarball, archive, want); err != nil {
		return err
	}
	g.line(locales.Message("firstrunMirrorVerifying"))
	stage := filepath.Join(work, "stage")
	if err := unpack(archive, m.root, stage); err != nil {
		return err
	}
	program := filepath.Join(stage, filepath.FromSlash(m.entry))
	if err := g.signedBy(ctx, program, m); err != nil {
		return err
	}
	core := strings.TrimSuffix(doc.Version, m.suffix)
	var dest, target string
	if m.single {
		dest = filepath.Join(g.home, ".local", "share", "claude", "versions", core)
		target, stage = dest, program
	} else {
		dest = filepath.Join(share, tool.Name, core)
		target = filepath.Join(dest, filepath.FromSlash(m.entry))
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	if err := os.RemoveAll(dest); err != nil {
		return err
	}
	if err := os.Rename(stage, dest); err != nil {
		return err
	}
	if err := link(target, filepath.Join(g.home, ".local", "bin", tool.Name)); err != nil {
		_ = os.RemoveAll(dest) // not left half installed
		return err
	}
	return nil
}

// download writes address to file, its SHA-512 checked against want.
func (g *Guide) download(ctx context.Context, address, file string, want []byte) error {
	resp, err := get(ctx, address)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	out, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	sum := sha512.New()
	const limit = 1 << 30
	total, shown := resp.ContentLength, int64(-1)
	var got int64
	buf := make([]byte, 256*1024)
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if got += int64(n); got > limit {
				return bad("%s", locales.FirstrunMirrorTooLarge())
			}
			sum.Write(buf[:n])
			if _, werr := out.Write(buf[:n]); werr != nil {
				return werr
			}
			if mb := got >> 20; mb != shown {
				shown = mb
				if total > 0 {
					g.line(locales.Message("firstrunMirrorProgress", mb, total>>20))
				} else {
					g.line(locales.Message("firstrunMirrorReceived", mb))
				}
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	if !bytes.Equal(sum.Sum(nil), want) {
		return bad("%s", locales.FirstrunMirrorFingerprintMismatch())
	}
	return out.Close()
}

// unpack puts the files under root in the tarball into dir; anything but
// plain files and directories under root, or a path that climbs out, is
// refused.
func unpack(archive, root, dir string) error {
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return bad("%s", locales.FirstrunMirrorUnpackFailed(err))
	}
	tr := tar.NewReader(gz)
	found := false
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return bad("%s", locales.FirstrunMirrorUnpackFailed(err))
		}
		name := path.Clean(strings.TrimPrefix(h.Name, "./"))
		rel, ok := strings.CutPrefix(name, root+"/")
		if !ok {
			continue
		}
		if !filepath.IsLocal(rel) {
			return bad("%s", locales.FirstrunMirrorBadPath(h.Name))
		}
		to := filepath.Join(dir, filepath.FromSlash(rel))
		switch h.Typeflag {
		case tar.TypeDir:
			err = os.MkdirAll(to, 0o755)
		case tar.TypeReg:
			found = true
			if err = os.MkdirAll(filepath.Dir(to), 0o755); err == nil {
				err = writeFile(to, tr, os.FileMode(h.Mode)&0o755|0o600)
			}
		default:
			return bad("%s", locales.FirstrunMirrorBadFile(h.Name))
		}
		if err != nil {
			return err
		}
	}
	if !found {
		return bad("%s", locales.FirstrunMirrorEmpty())
	}
	return nil
}

func writeFile(to string, r io.Reader, mode os.FileMode) error {
	out, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, r); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// signedBy: program carries m's maker's own Developer ID signature, intact.
func (g *Guide) signedBy(ctx context.Context, program string, m mirror) error {
	if info, err := os.Stat(program); err != nil || !info.Mode().IsRegular() {
		return bad("%s", locales.FirstrunMirrorEntryMissing(m.entry))
	}
	req := fmt.Sprintf(`=anchor apple generic and identifier "%s" and certificate leaf[subject.OU] = "%s"`, m.id, m.team)
	out, err := osexec.CommandContext(ctx, g.o.Codesign, "--verify", "--strict", "-R", req, program).CombinedOutput()
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return bad("%s", locales.FirstrunMirrorAppleSignature(m.maker, strings.TrimSpace(string(out))))
	}
	return nil
}

// link points name at target, replacing whatever name was.
func link(target, name string) error {
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		return err
	}
	tmp := name + ".heya-new"
	_ = os.Remove(tmp)
	if err := os.Symlink(target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, name); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
