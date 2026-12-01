package cloud

import (
	"bufio"
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// TestIntegrationNodes runs against real heya-relay nodes (local ones for
// development): HEYA_CLOUD_IT=1, HEYA_CLOUD_NODES=cn=http://127.0.0.1:18801,intl=…,
// HEYA_CLOUD_CODES=<file the nodes write "to code" lines to>.
func TestIntegrationNodes(t *testing.T) {
	if os.Getenv("HEYA_CLOUD_IT") != "1" {
		t.Skip("HEYA_CLOUD_IT=1 to run against nodes")
	}
	nodes, err := ParseNodes(os.Getenv("HEYA_CLOUD_NODES"))
	if err != nil || len(nodes) == 0 {
		t.Fatal("HEYA_CLOUD_NODES", err)
	}
	ctx := context.Background()
	c := &Client{Nodes: nodes}
	methods, n, err := c.Methods(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("node %s methods %v", n.ID, methods)
	email := "it-" + time.Now().Format("150405.000") + "@example.com"
	f, err := c.StartCode(ctx, email)
	if err != nil {
		t.Fatal(err)
	}
	code := waitCode(t, os.Getenv("HEYA_CLOUD_CODES"), email)
	key := testKey(t)
	login, err := c.FinishCode(ctx, f, code, NewDevice{Name: "测试 Mac", Key: key})
	if err != nil {
		t.Fatal(err)
	}
	s := Signer{Device: login.Device, Key: key}
	if err := c.Rename(ctx, s, login.Device, "改过名的 Mac"); err != nil {
		t.Fatal(err)
	}
	devices, err := c.Devices(ctx, s)
	if err != nil || len(devices) != 1 || devices[0].Name != "改过名的 Mac" || !devices[0].Self {
		t.Fatalf("devices %+v %v", devices, err)
	}
	if _, _, err := c.Enroll(ctx, s); err != nil {
		t.Fatal(err)
	}
	if err := c.Revoke(ctx, s, login.Device); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Devices(ctx, s); Code(err) != "revoked" && Code(err) != "unauthorized" {
		t.Fatalf("after signing out: %v", err)
	}
}

func waitCode(t *testing.T, path, email string) string {
	t.Helper()
	for range 50 {
		if f, err := os.Open(path); err == nil {
			sc := bufio.NewScanner(f)
			code := ""
			for sc.Scan() {
				if to, c, ok := strings.Cut(sc.Text(), " "); ok && to == email {
					code = c
				}
			}
			f.Close()
			if code != "" {
				return code
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("no code for", email)
	return ""
}
