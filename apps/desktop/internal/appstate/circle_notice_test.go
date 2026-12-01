package appstate

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func TestCircleNoticeFrame(t *testing.T) {
	var title, body string
	s := &State{deps: Deps{NotifyCircle: func(a, b string) { title, body = a, b }}}
	s.HandleFrame(context.Background(), "notice", json.RawMessage(`{"title":"小王开始练英语了","body":"一起练吧"}`))
	if title != "小王开始练英语了" || body != "一起练吧" {
		t.Fatal(title, body)
	}
	s.HandleFrame(context.Background(), "notice", json.RawMessage(`{"title":1}`))
	if title != "小王开始练英语了" {
		t.Fatal(title)
	}
}

func TestCircleOnlineFrame(t *testing.T) {
	var got []string
	s := &State{deps: Deps{CircleOnline: func(name, title string, seconds int) { got = append(got, fmt.Sprint(name, "/", title, "/", seconds)) }}}
	s.HandleFrame(context.Background(), "circle-online", json.RawMessage(`{"name":"el","title":"English","seconds":5}`))
	s.HandleFrame(context.Background(), "circle-online", json.RawMessage(`{"name":"el","seconds":0}`))
	s.HandleFrame(context.Background(), "circle-online", json.RawMessage(`{"name":"","seconds":3}`))
	if len(got) != 1 || got[0] != "el/English/5" {
		t.Fatal(got)
	}
}

func TestFeatureFramesReachRegisteredOverlays(t *testing.T) {
	var names []string
	s := &State{deps: Deps{FeatureEvent: func(name string, data []byte) { names = append(names, name) }}}
	for _, name := range []string{"circle-throw", "circle-seen", "future-feature-frame"} {
		s.HandleFrame(context.Background(), name, json.RawMessage(`{"app":"english"}`))
	}
	if len(names) != 3 || names[1] != "circle-seen" {
		t.Fatal(names)
	}
}
