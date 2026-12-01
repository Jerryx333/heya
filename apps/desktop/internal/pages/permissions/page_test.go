package permissions

import (
	"strings"
	"testing"

	"heya/apps/desktop/internal/appstate"
)

// TestPrivacyGroups: both of heya's processes are listed even unread, two
// nodes each keep their group, and other programs' records are left out.
func TestPrivacyGroups(t *testing.T) {
	got := privacyGroups([]appstate.Privacy{
		{Responsible: "/a/node", Permissions: map[string]string{}},
		{Responsible: "/b/node", Permissions: map[string]string{}},
		{Responsible: "/x/other", Permissions: map[string]string{}},
	})
	var names []string
	for _, g := range got {
		names = append(names, g.Responsible)
	}
	if strings.Join(names, ",") != "herdr-core,/a/node,/b/node" || got[0].Permissions != nil {
		t.Fatalf("groups: %v", names)
	}
}

func TestPrivacyOwnerUsesProductName(t *testing.T) {
	if got := privacyOwner("node"); got != "Heya 后台" {
		t.Fatal(got)
	}
}
