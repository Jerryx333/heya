package main

import (
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater/native"

	"heya/apps/desktop/internal/updatesource"
)

// updateDir is where Heya for friends gets its updates: the download
// directory of mygo.json's updates.url, which scripts/build-dist.sh sets in
// a file of its own (dist_build.go) as it adds updates to mygo.json. The
// owner's builds have neither.
var updateDir string

// updateMirrors are copies of updateDir by region, "cn=https://…/dl/heya"
//: read first by a Mac in that region, then updateDir.
var updateMirrors string

// useUpdates has Heya update itself in a build with updates: a little after
// launch and then daily it checks updateDir, and offers the new version in
// mygo's update window; once, at launch (mygo.Use panics the second time).
// mygo reads the directory through
// internal/updatesource, or not at all. It reports whether it does.
func (a *App) useUpdates() bool {
	if !mygo.Updater.Enabled() {
		return false
	}
	src, err := updatesource.New(updateDir, updateOrder(updateDir, updateMirrors, macRegion())...)
	if err != nil {
		a.log.Error("updates off", "err", err)
		return false
	}
	mygo.Updater.SetSource(src)
	mygo.Use(native.Plugin)
	a.log.Info("updates", "dirs", strings.Join(src.Dirs(), " "), "version", mygo.App.Version())
	return true
}

// updateOrder is the download directories to read: the region's mirror
// first, then updateDir, then the other mirrors.
func updateOrder(dir, mirrors, region string) []string {
	var first, rest []string
	for part := range strings.SplitSeq(mirrors, ",") {
		id, url, ok := strings.Cut(strings.TrimSpace(part), "=")
		if !ok || url == "" {
			continue
		}
		if id == region {
			first = append(first, url)
		} else {
			rest = append(rest, url)
		}
	}
	return append(append(first, dir), rest...)
}
