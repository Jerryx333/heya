package main

import (
	"strings"
	"testing"

	"heya/apps/desktop/locales"
)

func TestWindowsCloudIntroUsesComputerWording(t *testing.T) {
	if !strings.Contains(cloudIntro("windows"), "这台电脑") || strings.Contains(cloudIntro("windows"), "Mac") {
		t.Fatalf("Windows 登录介绍用词错误：%s", cloudIntro("windows"))
	}
	if cloudIntro("darwin") != locales.CloudIntro() {
		t.Fatal("Mac 登录介绍发生变化")
	}
}
