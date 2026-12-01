// Package cloud is Heya Mac's side of the Heya cloud account (heya-relay
// docs/design/cloud-account.md §1.1, §1.3, §1.4, §2.4): signing in with an
// email code or GitHub / Google, the account's devices, the enrolment code
// that brings this Mac's heya into the account, and which of the two nodes
// (cn, intl) answers. It is plain Go: no mygo, no heya source.
//
// Nodes: every node holds the whole device roster, so a request that one
// node does not answer, or answers too slowly, goes to the other without
// signing in again. A sign-in (code start and finish, OAuth start and
// finish) stays on the node it began on: the flow lives in that node's
// memory alone.
package cloud

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
)

// Node is one cloud node: its ID (cn, intl) and API origin.
type Node struct {
	ID  string
	API string
}

// ParseNodes reads "cn=https://a,intl=https://b": the nodes a build knows
// (dist_build.go), or HEYA_CLOUD_NODES for a test against local nodes. Only
// https, or http to the loopback.
func ParseNodes(text string) ([]Node, error) {
	var nodes []Node
	for part := range strings.SplitSeq(text, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, api, ok := strings.Cut(part, "=")
		if !ok || id == "" || slices.ContainsFunc(nodes, func(n Node) bool { return n.ID == id }) {
			return nil, fmt.Errorf("cloud: bad node %q", part)
		}
		u, err := url.Parse(api)
		if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.Trim(u.Path, "/") != "" {
			return nil, fmt.Errorf("cloud: bad node address %q", api)
		}
		host := u.Hostname()
		if u.Scheme != "https" && !(u.Scheme == "http" && (host == "127.0.0.1" || host == "localhost")) {
			return nil, fmt.Errorf("cloud: node %s must be https", id)
		}
		nodes = append(nodes, Node{ID: id, API: u.Scheme + "://" + u.Host})
	}
	return nodes, nil
}

// Order is nodes with the region's node first (cn for mainland China, intl
// for the rest), the others after it in the order given.
func Order(nodes []Node, region string) []Node {
	out := make([]Node, 0, len(nodes))
	for _, n := range nodes {
		if n.ID == region {
			out = append(out, n)
		}
	}
	for _, n := range nodes {
		if n.ID != region {
			out = append(out, n)
		}
	}
	return out
}

// Region is cn when the Mac's region or time zone is mainland China's,
// intl otherwise. locale is AppleLocale (zh_CN, en_CN, zh-Hans_CN), zone
// the IANA time zone.
func Region(locale, zone string) string {
	locale = strings.TrimSpace(locale)
	if strings.HasSuffix(locale, "_CN") || strings.HasSuffix(locale, "-CN") || strings.Contains(locale, "_CN@") {
		return "cn"
	}
	switch zone {
	case "Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin", "Asia/Urumqi", "PRC":
		return "cn"
	}
	return "intl"
}
