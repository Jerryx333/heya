package main

import (
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"
)

// The first-run guide's pages, each from the state the guide reports.
// SHOT_DIR=<dir> saves them as PNGs.
func TestGuidePages(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.front = true
	have := map[string]bool{"herdr-core": true}
	pages := []struct {
		name string
		snap firstrun.Snapshot
		want []string
		not  []string
	}{
		{"move", firstrun.Snapshot{Step: firstrun.Move}, []string{"打开「应用程序」文件夹", "退出 Heya", "从「应用程序」打开时，macOS 可能会再问一次是否打开从互联网下载的 App：点「打开」。"}, []string{"选 Agent"}},
		{"choose", firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{"claude": true}, Signed: map[firstrun.Agent]bool{firstrun.Claude: true}},
			[]string{"直接用这台 Mac 上的 Claude Code", "ChatGPT 订阅", "已安装", "已登录", "选 Agent", "安装", "登录", "启动"}, []string{"重试", "Heya 已经设成用 Claude Code，这里只能接着用它。"}},
		// heya's config names Claude already: the guide keeps to it.
		{"choose-fixed", firstrun.Snapshot{Step: firstrun.Choose, Agent: firstrun.Claude, Fixed: firstrun.Claude, Have: have},
			[]string{"Claude 订阅", "ChatGPT 订阅", "Heya 已经设成用 Claude Code，这里只能接着用它。"}, []string{"重试"}},
		{"start-failed", firstrun.Snapshot{Step: firstrun.Start, Agent: firstrun.Claude, Fixed: firstrun.Claude, Error: "heya 没有启动起来：✗ 状态库 heya.db"},
			[]string{"heya 没有启动起来：✗ 状态库 heya.db", "重试"}, []string{"换一个 Agent"}},
		{"login-fixed", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Codex, Fixed: firstrun.Codex, Have: have, Running: true},
			[]string{"等你登录…", "返回"}, []string{"换一个 Agent"}},
		{"install", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Claude, Have: have, Running: true, Installing: "claude", Line: "Setting up Claude Code..."},
			[]string{"Agent 用的终端", "Claude Code", "Setting up Claude Code..."}, []string{"待安装", "重试", "herdr-core"}},
		{"install-failed", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Codex, Have: have, Error: "Codex 没装上：curl: (22) The requested URL returned error: 503"},
			[]string{"Codex 没装上：curl: (22) The requested URL returned error: 503", "重试", "换一个 Agent", "待安装"}, nil},
		// Installed anew, the old one still found first: the row says so, not「待安装」.
		{"install-still-old", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Codex, Have: have, Shadowed: "codex", Error: "这台 Mac 上的 Codex 是 0.149.1 版，太旧了"},
			[]string{"新版已装好", "这台 Mac 上的 Codex 是 0.149.1 版，太旧了", "重试"}, []string{"待安装"}},
		{"login", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Claude, Have: have, Running: true, LoginURL: "https://claude.ai/oauth/authorize?x", AsksCode: true},
			[]string{"等你登录…", "重新打开登录页", "提交", "换一个 Agent"}, []string{"重试"}},
		{"start", firstrun.Snapshot{Step: firstrun.Start, Agent: firstrun.Codex, Running: true, Line: "→ 启动 ai.heya.daemon"},
			[]string{"正在启动 Heya，第一次要多等一会儿…", "→ 启动 ai.heya.daemon", "macOS 会提示 Heya 可以在后台运行（可能还有一项叫「env」）：那是 Heya 和它干活用的终端，留着别关。"}, nil},
		// The free source: its card, the wait for 小浣熊, then the real try.
		{"free-card", firstrun.Snapshot{Step: firstrun.Choose, Have: have}, []string{"没有模型？先用免费的", "免费", "国产模型的密钥"}, nil},
		{"free-install", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Claude, Free: true, Have: have, Running: true},
			[]string{"去下载小浣熊", "等你装好、登录…", "换一个 Agent", "登录"}, []string{"重新打开登录页"}},
		{"free-signin", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Claude, Free: true, FreeApp: true, Have: have, Running: true},
			[]string{"打开小浣熊", "等你装好、登录…"}, []string{"去下载小浣熊"}},
		{"free-try", firstrun.Snapshot{Step: firstrun.Start, Agent: firstrun.Claude, Free: true, Trying: true, Running: true},
			[]string{"正在试一下：让免费模型改一个练习文件，一两分钟…"}, []string{"正在启动 Heya，第一次要多等一会儿…"}},
		{"free-failed", firstrun.Snapshot{Step: firstrun.Start, Agent: firstrun.Claude, Free: true, Fixed: firstrun.Claude, FixedAPI: true, FixedFree: true,
			Error: "试一下没通过：小浣熊的免费额度暂时被限了（一般半小时左右恢复），过一会儿再让任务接着做。没有换用别的模型，也没有花钱。"},
			[]string{"试一下没通过：小浣熊的免费额度暂时被限了（一般半小时左右恢复），过一会儿再让任务接着做。没有换用别的模型，也没有花钱。", "重试"}, []string{"换一个 Agent"}},
	}
	for _, page := range pages {
		for _, dark := range []bool{false, true} {
			tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.guideView(c, page.snap) }, 900, 640)
			tt.SetDark(dark)
			tt.Frame()
			for _, text := range page.want {
				if !showsText(tt, text) {
					t.Errorf("%s: 没有「%s」：%q", page.name, text, tt.Texts())
				}
			}
			for _, text := range page.not {
				if tt.HasText(text) {
					t.Errorf("%s: 不该有「%s」", page.name, text)
				}
			}
			if dir := os.Getenv("SHOT_DIR"); dir != "" {
				name := page.name
				if dark {
					name += "-dark"
				}
				f, err := os.Create(filepath.Join(dir, "guide-"+name+".png"))
				if err != nil {
					t.Fatal(err)
				}
				_ = png.Encode(f, tt.Image())
				_ = f.Close()
			}
		}
	}
}

// The guide's relay and model maker form, each from the form as the
// friend left it and the state the guide reports. SHOT_DIR=<dir> saves them.
func TestGuideAPIPages(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.front = true
	a.guide = firstrun.New(firstrun.Options{})
	have := map[string]bool{"herdr-core": true, "claude": true}
	choose := firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{}}
	kimiTried := firstrun.APIChoice{Agent: firstrun.Claude, Provider: "kimi", Key: "sk-test-secret"}
	pages := []struct {
		name string
		form guideAPIForm
		snap firstrun.Snapshot
		want []string
		not  []string
	}{
		{"choose", guideAPIForm{}, choose, []string{"国产模型的密钥", "有 DeepSeek、Kimi、智谱、通义千问、MiniMax 的密钥选这个；中转站的地址和密钥也在这里填", "登录"}, []string{"试一下，接着装"}},
		{"relay", guideAPIForm{open: true, agent: firstrun.Claude, base: "https://relay.example.com", key: "sk-test-secret"}, choose,
			[]string{"用在", "Claude Code", "Codex", "服务", "Kimi", "智谱 GLM", "DeepSeek", "通义千问", "MiniMax", "中转站", "地址", "模型", "密钥", "试一下，接着装", "返回"},
			[]string{"sk-test-secret", "停下", "4"}}, // three steps: no sign-in
		{"maker", guideAPIForm{open: true, agent: firstrun.Claude, provider: "kimi"}, choose,
			[]string{"模型", "密钥"}, []string{"地址"}},
		{"codex", guideAPIForm{open: true, agent: firstrun.Codex}, choose,
			[]string{"地址", "只给 Heya 起的 Codex 用，不改它自己的设置。"}, []string{"服务", "Kimi"}},
		{"trying", guideAPIForm{open: true, agent: firstrun.Claude, provider: "qwen", key: "sk-test-secret"},
			firstrun.Snapshot{Step: firstrun.Choose, Agent: firstrun.Claude, API: true, Running: true, Line: "正在试 通义千问 Coding Plan（国内）…"},
			[]string{"正在试 通义千问 Coding Plan（国内）…", "停下"}, []string{"返回", "sk-test-secret"}},
		{"refused", guideAPIForm{open: true, agent: firstrun.Claude, provider: "kimi", key: "sk-test-secret", tried: kimiTried},
			firstrun.Snapshot{Step: firstrun.Choose, Agent: firstrun.Claude, API: true, Error: "Kimi 不认这个密钥（试了 4 个入口）。确认复制完整，套餐、国内还是海外都对得上。Kimi 开放平台（国内）：Invalid Authentication"},
			[]string{"Kimi 不认这个密钥（试了 4 个入口）。确认复制完整，套餐、国内还是海外都对得上。Kimi 开放平台（国内）：Invalid Authentication", "试一下，接着装", "返回"}, []string{"重试", "换一个 Agent"}},
		{"install", guideAPIForm{open: true, agent: firstrun.Claude, provider: "kimi"},
			firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Claude, API: true, Via: "Kimi 开放平台（国内）", Have: have, Running: true, Installing: "claude"},
			[]string{"已连上 Kimi 开放平台（国内）", "选 Agent", "安装", "启动"}, []string{"登录"}},
	}
	for _, page := range pages {
		for _, dark := range []bool{false, true} {
			a.guideAPI = page.form
			tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.guideView(c, page.snap) }, 900, 680)
			tt.SetDark(dark)
			tt.Frame()
			for _, text := range page.want {
				if !showsText(tt, text) {
					t.Errorf("%s: 没有「%s」：%q", page.name, text, tt.Texts())
				}
			}
			for _, text := range page.not {
				if tt.HasText(text) {
					t.Errorf("%s: 不该有「%s」", page.name, text)
				}
			}
			if dir := os.Getenv("SHOT_DIR"); dir != "" {
				name := page.name
				if dark {
					name += "-dark"
				}
				f, err := os.Create(filepath.Join(dir, "guide-api-"+name+".png"))
				if err != nil {
					t.Fatal(err)
				}
				_ = png.Encode(f, tt.Image())
				_ = f.Close()
			}
		}
	}
}

// Why the last try failed goes once the friend changes what was tried, to
// another maker say: it was not said of that one.
func TestGuideAPIFormDropsAnAnswerToWhatItNoLongerHolds(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.front = true
	a.guide = firstrun.New(firstrun.Options{})
	refused := "Kimi 不认这个密钥（试了 4 个入口）。确认复制完整，套餐、国内还是海外都对得上。Kimi 开放平台（国内）：Invalid Authentication"
	a.guideAPI = guideAPIForm{open: true, agent: firstrun.Claude, provider: "kimi", key: "sk-test-secret"}
	a.guideAPI.tried = a.guideAPI.choice()
	snap := firstrun.Snapshot{Step: firstrun.Choose, Agent: firstrun.Claude, API: true, Error: refused}
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.guideView(c, snap) }, 900, 680)
	tt.Frame()
	if !tt.HasText(refused) {
		t.Fatalf("没有试过的答复：%q", tt.Texts())
	}
	if err := tt.Click("智谱 GLM"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if a.guideAPI.provider != "glm" || tt.HasText(refused) {
		t.Fatalf("换成智谱后：服务 %q，还有 Kimi 的答复 %v", a.guideAPI.provider, tt.HasText(refused))
	}
	if err := tt.Click("Kimi"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !tt.HasText(refused) {
		t.Fatal("换回 Kimi，表单又和试过的一样了，答复却没有了")
	}
}

// Decision: an agent already installed and signed in here goes on top,
// on its own card; its subscription card is not shown twice.
func TestGuideChoosePutsTheReadyAgentOnTop(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.front = true
	a.guide = firstrun.New(firstrun.Options{})
	snap := firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{"claude": true, "codex": true}, Signed: map[firstrun.Agent]bool{firstrun.Claude: true}}
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.guideView(c, snap) }, 900, 760)
	tt.Frame()
	texts := strings.Join(tt.Texts(), "\n")
	ready, key := strings.Index(texts, "直接用这台 Mac 上的 Claude Code"), strings.Index(texts, "国产模型的密钥")
	if ready < 0 || key < 0 || ready > key {
		t.Fatalf("已装好的不在最上面：%q", tt.Texts())
	}
	for _, text := range []string{"已经装好、登录好了，不用再装、再登录", "直接选最上面那张", "ChatGPT 订阅", "没有模型？先用免费的"} {
		if !tt.HasText(text) {
			t.Errorf("没有「%s」：%q", text, tt.Texts())
		}
	}
	if tt.HasText("Claude 订阅") || tt.HasText("选第一张") {
		t.Errorf("Claude 订阅卡或旧说明还在：%q", tt.Texts())
	}
	if err := tt.Click("直接用这台 Mac 上的 Claude Code"); err != nil {
		t.Fatal(err)
	}
	if dir := os.Getenv("SHOT_DIR"); dir != "" {
		f, err := os.Create(filepath.Join(dir, "guide-choose-ready.png"))
		if err != nil {
			t.Fatal(err)
		}
		_ = png.Encode(f, tt.Image())
		_ = f.Close()
	}
}
