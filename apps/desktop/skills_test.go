package main

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"

	"heya/apps/desktop/internal/pages/skills"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

type skillUIData struct {
	mu         sync.Mutex
	list       heyaapi.SkillsResponse
	plan       heyaapi.SkillPlan
	requests   []heyaapi.SkillPlanRequest
	applies    int
	applied    []string // the plan IDs applied
	confirmed  []string
	switches   []bool
	removed    []string
	borrowed   []string
	unborrowed []string
	refreshes  int
	err        error
}

var skillsOf sync.Map

func (f *testAPI) skillData() *skillUIData {
	value, _ := skillsOf.LoadOrStore(f, &skillUIData{})
	return value.(*skillUIData)
}
func (f *testAPI) Skills(context.Context) (heyaapi.SkillsResponse, error) {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	// Every read is a new immutable snapshot, as a decoded HTTP response is.
	raw, _ := json.Marshal(d.list)
	var out heyaapi.SkillsResponse
	_ = json.Unmarshal(raw, &out)
	return out, nil
}
func (f *testAPI) RefreshSkills(ctx context.Context) (heyaapi.SkillsResponse, error) {
	d := f.skillData()
	d.mu.Lock()
	d.refreshes++
	d.mu.Unlock()
	return f.Skills(ctx)
}
func (f *testAPI) PlanSkill(_ context.Context, request heyaapi.SkillPlanRequest) (heyaapi.SkillPlan, error) {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.requests = append(d.requests, request)
	return d.plan, d.err
}
func (f *testAPI) ApplySkill(_ context.Context, id string, confirmed []string) (string, error) {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.applies++
	d.applied = append(d.applied, id)
	d.confirmed = append([]string{}, confirmed...)
	return d.plan.Name, d.err
}
func (f *testAPI) SetSkillEnabled(_ context.Context, name string, on bool) error {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.switches = append(d.switches, on)
	if d.err != nil {
		return d.err
	}
	for i := range d.list.Installed {
		if d.list.Installed[i].Name == name {
			d.list.Installed[i].Enabled = on
		}
	}
	return nil
}
func (f *testAPI) RemoveSkill(_ context.Context, name string) error {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.removed = append(d.removed, name)
	return d.err
}
func (f *testAPI) BorrowSkill(_ context.Context, name string) error {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.borrowed = append(d.borrowed, name)
	if d.err != nil {
		return d.err
	}
	for i, skill := range d.list.Elsewhere {
		if skill.Name != name {
			continue
		}
		d.list.Elsewhere = append(d.list.Elsewhere[:i], d.list.Elsewhere[i+1:]...)
		d.list.Installed = append(d.list.Installed, heyaapi.InstalledSkill{Name: skill.Name, Description: skill.Description, Dir: skill.Dir, Linked: true, Group: "own",
			Origin: heyaapi.SkillOrigin{Kind: "borrowed", Program: skill.Program}, Enabled: true})
		break
	}
	return nil
}
func (f *testAPI) UnborrowSkill(_ context.Context, name string) error {
	d := f.skillData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.unborrowed = append(d.unborrowed, name)
	if d.err != nil {
		return d.err
	}
	for i, skill := range d.list.Installed {
		if skill.Name != name || skill.Origin.Kind != "borrowed" {
			continue
		}
		d.list.Installed = append(d.list.Installed[:i], d.list.Installed[i+1:]...)
		d.list.Elsewhere = append(d.list.Elsewhere, heyaapi.ElsewhereSkill{Name: skill.Name, Description: skill.Description, Program: skill.Origin.Program, Dir: skill.Dir})
		break
	}
	return nil
}
func skillFixture() *skillUIData {
	return &skillUIData{
		list: heyaapi.SkillsResponse{Managed: true,
			Installed: []heyaapi.InstalledSkill{
				{Name: "own-skill", Group: "own", Enabled: true, Origin: heyaapi.SkillOrigin{Kind: "folder"}},
				{Name: "store-skill", Description: "精选的一套方法", Group: "store", Enabled: true, Origin: heyaapi.SkillOrigin{Kind: "store", Version: 1}, Update: &heyaapi.SkillUpdate{Version: 2}},
			},
			Available: []heyaapi.SkillCatalogEntry{{Name: "text", Title: "纯文字方法", Description: "把事情做清楚", Version: 1}},
		},
		plan: heyaapi.SkillPlan{ID: "preview", Name: "text", Origin: heyaapi.SkillOrigin{Kind: "store"}, Uses: heyaapi.SkillUses{Network: "no", Secrets: "no", Declared: true}},
	}
}

// skillRichFixture adds the two kinds the one list has to tell apart: Heya's own,
// and one borrowed from Claude Code; the other programs' folders hold two more.
func skillRichFixture() *skillUIData {
	d := skillFixture()
	d.list.Installed = append(d.list.Installed,
		heyaapi.InstalledSkill{Name: "heya-use", Description: "how to use Heya", Group: "builtin", Enabled: true, Dir: "/Users/x/engine/skills/heya-use", Origin: heyaapi.SkillOrigin{Kind: "builtin"}},
		heyaapi.InstalledSkill{Name: "borrowed-skill", Description: "borrowed from another program", Group: "own", Enabled: true, Linked: true, Dir: "/Users/x/.claude/skills/borrowed-skill",
			Origin: heyaapi.SkillOrigin{Kind: "borrowed", Program: "claude"}})
	d.list.Elsewhere = []heyaapi.ElsewhereSkill{
		{Name: "example-skill", Description: "another program's method", Program: "codex", Dir: "/Users/x/.codex/skills/example-skill"},
		{Name: "shared-skill", Description: "kept in the shared folder", Program: "agents", Dir: "/Users/x/.agents/skills/shared-skill"},
	}
	return d
}
func readySkills(t *testing.T, d *skillUIData) (*testApp, *ui.Tester) {
	t.Helper()
	api := seatsAPI()
	skillsOf.Store(api, d)
	t.Cleanup(func() { skillsOf.Delete(api) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSkills(context.Background())
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Gap(12).Children(func() {
			h.a.skills.Segment(c, h.a.state.Snapshot().Skills.List)
			h.a.skills.View(c, h.a.state.Snapshot().Skills)
		})
		h.a.skills.Modals(c)
		h.a.questionModal(c)
	}, 900, 1600)
	return h, tt
}

// openSkill opens a skill's details, where everything done with it is.
func openSkill(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	mustClick(t, tt, "详情 "+name)
	tt.Frame()
	mustLabel(t, tt, "技能详情 "+name)
}

// showInstalled opens 在用, where the switches and the removing are.
func showInstalled(t *testing.T, tt *ui.Tester, count string) {
	t.Helper()
	_ = count
	mustClick(t, tt, "在用")
	tt.Frame()
}

// The page is a row of the left column and opens on what can be installed; what is
// installed is one click away, in one list by name with a word of where each came from
//. Nothing on it says 商店.
func TestSkillsRowFeaturedFirstAndInstalledBehindItsButton(t *testing.T) {
	d := skillFixture()
	h, tt := readySkills(t, d)
	for _, text := range []string{"精选技能", "纯文字方法", "把事情做清楚", "在用", "精选", "过滤技能"} {
		mustLabel(t, tt, text)
	}
	if hasLabel(tt, "own-skill") || hasLabel(tt, "store-skill") || hasLabel(tt, "已安装") {
		t.Fatal("the first view lists what is installed")
	}
	// The entry is a tab of Settings, after AI, not a row of the main window.
	h.a.selectSettings()
	set := ui.NewTester(h.a.settingsView, 1040, 1500)
	mustClick(t, set, "技能")
	set.Frame()
	if h.a.settingsTab != tabSkills {
		t.Fatal("the tab did not open the page")
	}
	for _, text := range []string{"教 Heya 做事的方法；别的程序装的也能拿来用", "精选技能", "在用"} {
		mustLabel(t, set, text)
	}
	if main := ui.NewTester(h.a.mainView, 1200, 900); hasLabel(main, "技能") {
		t.Fatal("the main window's left column still has the row")
	}
	for _, text := range append(set.Texts(), tt.Texts()...) {
		if strings.Contains(text, "商店") {
			t.Errorf("the page says 商店: %q", text)
		}
	}
	showInstalled(t, tt, "2")
	for _, text := range []string{"Heya 在用的 2", "自己加的", "精选", "own-skill", "还没有说明", "store-skill"} {
		mustLabel(t, tt, text)
	}
	for _, gone := range []string{"从精选装的", "还没有自己加的技能", "还没有装精选技能"} {
		if hasLabel(tt, gone) {
			t.Errorf("the installed view still has the old group %q", gone)
		}
	}
	if hasLabel(tt, "纯文字方法") {
		t.Fatal("the installed view lists what is not installed")
	}
	d.mu.Lock()
	d.list.Installed = nil
	d.list.Available = nil
	d.mu.Unlock()
	h.a.state.RefreshSkills(context.Background())
	tt.Frame()
	for _, text := range []string{"Heya 在用的 0", "Heya 还没有在用的技能。去精选里挑一个，或者自己加一个。"} {
		mustLabel(t, tt, text)
	}
	mustClick(t, tt, "精选")
	tt.Frame()
	mustLabel(t, tt, "暂时没有可安装的技能")
}

func searchSkills(t *testing.T, tt *ui.Tester, query string) {
	t.Helper()
	mustClick(t, tt, "过滤技能")
	tt.Key(ui.Cmd, ui.KeyA)
	tt.Type(query)
	tt.Frame()
}

func TestSkillSearchNarrowsTheCards(t *testing.T) {
	d := skillFixture()
	d.list.Available = append(d.list.Available, heyaapi.SkillCatalogEntry{Name: "checkup", Title: "代码体检", Description: "给仓库做体检", Version: 1})
	_, tt := readySkills(t, d)
	searchSkills(t, tt, "体检")
	mustLabel(t, tt, "代码体检")
	if hasLabel(tt, "纯文字方法") || hasLabel(tt, "store-skill") {
		t.Fatal("search kept what does not match")
	}
	searchSkills(t, tt, "没有这个")
	mustLabel(t, tt, "没有找到「没有这个」")
}

func TestSkillTextInstallAndScriptConsent(t *testing.T) {
	d := skillFixture()
	h, tt := readySkills(t, d)
	openSkill(t, tt, "text")
	mustClick(t, tt, "安装 text")
	tt.Frame()
	if d.applies != 1 || len(d.confirmed) != 0 || h.a.state.Snapshot().Skills.Plan != nil {
		t.Fatal("text install not automatic")
	}
	d.plan.Confirm = []string{"scripts", "unsigned", "replace-own", "replace-changed"}
	d.plan.Uses = heyaapi.SkillUses{Scripts: []string{"run.sh", "tool.py"}, Network: "yes", Secrets: "unknown", Hints: []string{"发现网络命令"}}
	d.plan.Origin = heyaapi.SkillOrigin{Kind: "github", Source: &heyaapi.SkillGithubSource{Owner: "sample", Repo: "methods", Commit: "1234567890123456789012345678901234567890"}}
	d.plan.Replaces = &heyaapi.SkillReplacement{Group: "own", Changed: true}
	openSkill(t, tt, "text")
	mustClick(t, tt, "安装 text")
	tt.Frame()
	for _, text := range []string{"确认安装技能", "程序和其他文件：\nrun.sh\ntool.py", "使用时联网：会", "使用时要密钥：未核实", "找到的线索：\n发现网络命令",
		"安装时不会运行里面的代码。用的时候，Agent 可能照技能说的跑命令。这里写的不是权限限制。", "来源：GitHub · sample/methods · 1234567890123456789012345678901234567890",
		"这个技能不是精选里的，没有人替它担保。装上后，以后每个新任务的 Agent 都会读到它。", "会盖掉你自己加的「text」", "被盖掉的那份在本地改过。"} {
		mustLabel(t, tt, text)
	}
	mustClick(t, tt, "取消")
	tt.Frame()
	if d.applies != 1 || h.a.state.Snapshot().Skills.Plan != nil {
		t.Fatal("cancel installed")
	}
	openSkill(t, tt, "text")
	mustClick(t, tt, "安装 text")
	tt.Frame()
	mustClick(t, tt, "确认安装")
	tt.Frame()
	if d.applies != 2 || !reflect.DeepEqual(d.confirmed, d.plan.Confirm) || !reflect.DeepEqual(d.applied, []string{"preview", "preview"}) {
		t.Fatal("confirmation lost", d.applied)
	}
}

func TestSkillToggleRemoveUpdateAndStatuses(t *testing.T) {
	d := skillFixture()
	h, tt := readySkills(t, d)
	showInstalled(t, tt, "2")
	for _, label := range []string{"技能开关 own-skill", "卸载 store-skill", "让 Agent 介绍和修改 own-skill"} {
		if hasLabel(tt, label) {
			t.Errorf("the row itself has %s: it belongs in the details", label)
		}
	}
	// A newer version is in the row itself, with its button.
	mustLabel(t, tt, "有新版 2")
	mustLabel(t, tt, "更新 store-skill")
	openSkill(t, tt, "own-skill")
	mustClick(t, tt, "技能开关 own-skill")
	tt.Frame()
	if len(d.switches) != 1 || d.switches[0] || h.a.state.Snapshot().Skills.List.Installed[0].Enabled {
		t.Fatal("switch not saved")
	}
	// The switch leaves the details open; 关闭 shuts them, and the card says 已关闭.
	mustLabel(t, tt, "技能详情 own-skill")
	mustClick(t, tt, "关闭")
	tt.Frame()
	if hasLabel(tt, "技能详情 own-skill") {
		t.Fatal("details not shut")
	}
	mustLabel(t, tt, "已关闭")
	openSkill(t, tt, "store-skill")
	mustLabel(t, tt, "来源：精选技能 · 版本 1")
	mustClick(t, tt, "卸载 store-skill")
	tt.Frame()
	mustClick(t, tt, "取消")
	tt.Frame()
	if len(d.removed) != 0 || hasLabel(tt, "技能详情 store-skill") {
		t.Fatal("cancel removed, or the details stayed under the question")
	}
	openSkill(t, tt, "store-skill")
	mustClick(t, tt, "卸载 store-skill")
	tt.Frame()
	mustClick(t, tt, "确认卸载")
	tt.Frame()
	if !reflect.DeepEqual(d.removed, []string{"store-skill"}) {
		t.Fatal(d.removed)
	}
	mustClick(t, tt, "更新 store-skill")
	tt.Frame()
	tt.Frame()
	if len(d.requests) != 1 || d.requests[0].Update != "store-skill" || d.requests[0].From != nil {
		t.Fatal("wrong update request")
	}
	problem := "invalid"
	d.mu.Lock()
	d.list.Installed[0].Problem = &problem
	d.list.Installed[0].Changed = true
	d.list.Installed[0].Withdrawn = &heyaapi.SkillWithdrawn{Blocked: true, Reason: "发布者撤回"}
	d.mu.Unlock()
	h.a.state.RefreshSkills(context.Background())
	tt.Frame()
	mustLabel(t, tt, "已下架")
	openSkill(t, tt, "own-skill")
	for _, text := range []string{"读不了：里面有链接、特殊文件或文件太大，没法完整检查", "本地改过", "已下架：发布者撤回"} {
		mustLabel(t, tt, text)
	}
	_ = tt.Click("技能开关 own-skill")
	tt.Frame()
	if len(d.switches) != 1 {
		t.Fatal("blocked switch wrote")
	}
}

// The owner's Mac: its whitelist to read, nothing to change; a catalog that cannot be
// reached is said, and does not stop what is local.
func TestSkillUnmanagedAndCatalogOffline(t *testing.T) {
	d := skillFixture()
	d.list.Managed = false
	offline, cached := "network", "2026-11-11T00:00:00Z"
	d.list.Catalog.Error = &offline
	d.list.Catalog.FetchedAt = &cached
	h, tt := readySkills(t, d)
	for _, text := range []string{"纯文字方法", "暂时连不上技能目录 · 暂时连不上，请稍后重试 · 上次取到：" + cached} {
		mustLabel(t, tt, text)
	}
	mustClick(t, tt, "刷新技能目录")
	tt.Frame()
	if d.refreshes != 1 {
		t.Fatal("retry not refreshing")
	}
	showInstalled(t, tt, "2")
	openSkill(t, tt, "own-skill")
	mustClick(t, tt, "关闭")
	tt.Frame()
	openSkill(t, tt, "store-skill")
	mustLabel(t, tt, "来源：这台 Mac 的配置")
	for _, label := range []string{"＋ 添加技能", "技能开关 own-skill", "技能开关 store-skill", "安装 text", "更新 store-skill", "卸载 store-skill", "删除 own-skill", "让 Agent 写", "只有说明文字"} {
		if hasLabel(tt, label) {
			t.Errorf("unmanaged has %s", label)
		}
	}
	mustClick(t, tt, "关闭")
	tt.Frame()
	// A catalog failure must not disable local management.
	d.mu.Lock()
	d.list.Managed = true
	d.mu.Unlock()
	h.a.state.RefreshSkills(context.Background())
	tt.Frame()
	openSkill(t, tt, "own-skill")
	mustClick(t, tt, "技能开关 own-skill")
	tt.Frame()
	if len(d.switches) != 1 {
		t.Fatal("offline catalog disabled local switch")
	}
}

type skillFolderHost struct{ skillsHost }

func (h skillFolderHost) ChooseFolder(then func(string)) { then("/tmp/example-skill") }

func TestSkillAddPrefillGithubAndFolderPlan(t *testing.T) {
	d := skillFixture()
	h, tt := readySkills(t, d)
	h.a.skills = skills.New(skillFolderHost{skillsHost{h.a}})
	tt.Frame()
	showInstalled(t, tt, "2")
	mustClick(t, tt, "＋ 添加技能")
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "让 Agent 写")
	tt.Frame()
	if h.a.newDraft != "帮我做一个技能：" || !h.a.focusNew || h.a.sel != selNew {
		t.Fatal("task not prefilled")
	}
	mustClick(t, tt, "＋ 添加技能")
	tt.Frame()
	mustClick(t, tt, "从 GitHub 导入…")
	tt.Frame()
	mustClick(t, tt, "GitHub 链接")
	tt.Type("https://example.com/skill")
	tt.Frame()
	mustClick(t, tt, "预览导入")
	tt.Frame()
	if len(d.requests) != 1 || d.requests[0].From.Github != "https://example.com/skill" {
		t.Fatal("wrong GitHub request")
	}
	// The fake picker returns its selected absolute path to the real page.
	mustClick(t, tt, "取消导入")
	tt.Frame()
	mustClick(t, tt, "从文件夹导入…")
	tt.Frame()
	if len(d.requests) != 2 || d.requests[1].From.Path != "/tmp/example-skill" {
		t.Fatal("wrong folder request")
	}
}

func TestSkillPublisherNotesShortCommitAndEnglish(t *testing.T) {
	_, page := readySkills(t, skillFixture())
	showLanguage(t, page, "en")
	for _, text := range []string{"Filter skills", "Featured skills", "In use", "Featured", "Details of text"} {
		mustLabel(t, page, text)
	}
	if err := page.Click("Details of text"); err != nil {
		t.Fatal(err)
	}
	page.Frame()
	for _, text := range []string{"Skill details: text", "Install text", "Install", "Close"} {
		mustLabel(t, page, text)
	}
}

// What the review of the new page found.
func TestSkillWriteErrorSurvivesReadRefresh(t *testing.T) {
	d := skillFixture()
	h, tt := readySkills(t, d)
	d.mu.Lock()
	d.err = &heyaapi.Error{Status: 409, Code: "conflict"}
	d.mu.Unlock()
	h.a.state.RemoveSkill(context.Background(), "own-skill")
	h.a.state.RefreshSkills(context.Background())
	if got := h.a.state.Snapshot().Skills.Error; got != "conflict" {
		t.Fatalf("refresh erased the write's error: %q", got)
	}
	tt.Frame()
	mustLabel(t, tt, "同名技能刚有变动，或读不全，请处理后重新预览")
	// The next change the person asks for starts clean.
	d.mu.Lock()
	d.err = nil
	d.mu.Unlock()
	h.a.state.SetSkillEnabled(context.Background(), "own-skill", false)
	if got := h.a.state.Snapshot().Skills.Error; got != "" {
		t.Fatalf("an old error outlived the next change: %q", got)
	}
}

func TestSkillSearchInInstalledSaysNoMatchNotNoneInstalled(t *testing.T) {
	_, tt := readySkills(t, skillFixture())
	showInstalled(t, tt, "2")
	searchSkills(t, tt, "没有这个")
	mustLabel(t, tt, "没有找到「没有这个」")
	for _, wrong := range []string{"还没有自己加的技能", "还没有装精选技能", "Heya 在用的（0 / 2）"} {
		if hasLabel(tt, wrong) {
			t.Errorf("a search with no match says %q", wrong)
		}
	}
}

// A search that matches in one part draws that part only: no bare heading, no 没有找到 beside a match.
func TestSkillSearchInInstalledHidesGroupsWithoutAMatch(t *testing.T) {
	_, tt := readySkills(t, skillFixture())
	showInstalled(t, tt, "2")
	own, store := "own-skill", "store-skill"
	searchSkills(t, tt, store)
	mustLabel(t, tt, "详情 "+store)
	for _, wrong := range []string{"自己加的", "详情 " + own, "没有找到「" + store + "」"} {
		if hasLabel(tt, wrong) {
			t.Errorf("a search that matches only a 精选 skill still shows %q", wrong)
		}
	}
	searchSkills(t, tt, "没有这个")
	for _, wrong := range []string{"自己加的", "从精选装的", "Heya 在用的"} {
		if hasText(tt, wrong) {
			t.Errorf("a search with no match still shows %q", wrong)
		}
	}
}

// The go-ahead is asked on the skills page only: leaving it drops the waiting preview.
func TestSkillPreviewIsDroppedWhenThePersonLeavesThePage(t *testing.T) {
	d := skillFixture()
	d.plan.Confirm = []string{"scripts"}
	d.plan.Uses = heyaapi.SkillUses{Scripts: []string{"run.sh"}}
	h, _ := readySkills(t, d)
	h.a.settingsTab = tabSkills
	h.a.selectSettings()
	set := ui.NewTester(h.a.settingsView, 1040, 1500)
	openSkill(t, set, "text")
	mustClick(t, set, "安装 text")
	set.Frame()
	mustLabel(t, set, "确认安装技能")
	h.a.settingsTab = tabAIs
	set.Frame()
	set.Frame()
	if hasLabel(set, "确认安装技能") || h.a.state.Snapshot().Skills.Plan != nil {
		t.Fatal("the preview outlived the tab")
	}
	h.a.settingsTab = tabSkills
	set.Frame()
	openSkill(t, set, "text")
	h.a.settingsTab = tabAIs
	set.Frame()
	h.a.settingsTab = tabSkills
	set.Frame()
	if _, open := set.AccessByRole(ui.RoleButton, "安装 text"); open {
		t.Fatal("details left open behind another tab")
	}
	h.a.settingsTab = tabAIs
	set.Frame()
	// One that comes back while the person is on another tab is dropped too.
	h.a.state.PlanSkill(context.Background(), heyaapi.SkillPlanRequest{From: &heyaapi.SkillSource{Store: "text"}})
	set.Frame()
	set.Frame()
	if hasLabel(set, "确认安装技能") || h.a.state.Snapshot().Skills.Plan != nil || d.applies != 0 {
		t.Fatal("a preview was sprung over another tab, or applied")
	}
	// And one left when Settings shut: the main window drops it.
	h.a.settingsOpen, h.a.settingsFront = false, false
	h.a.state.PlanSkill(context.Background(), heyaapi.SkillPlanRequest{From: &heyaapi.SkillSource{Store: "text"}})
	main := ui.NewTester(h.a.mainView, 1200, 900)
	main.Frame()
	if h.a.state.Snapshot().Skills.Plan != nil || d.applies != 0 {
		t.Fatal("a preview outlived the Settings window")
	}
}

//.
func TestSkillAskAIStartsATaskAboutItAndALinkIsRemovedNotDeleted(t *testing.T) {
	d := skillFixture()
	d.list.Installed[0].Dir = "/Users/x/.heya/skills/own-skill"
	d.list.Installed = append(d.list.Installed, heyaapi.InstalledSkill{Name: "chrome-use", Description: "drives the browser", Group: "own", Enabled: true, Linked: true, Dir: "/Users/x/code/chrome-use", Origin: heyaapi.SkillOrigin{Kind: "own"}})
	h, tt := readySkills(t, d)
	showInstalled(t, tt, "3")
	// A link: where it is, no guess at what it uses, and it is removed, its folder left.
	openSkill(t, tt, "chrome-use")
	mustLabel(t, tt, "位置：/Users/x/code/chrome-use")
	if hasLabel(tt, "删除 chrome-use") {
		t.Fatal("a linked skill offers to be deleted")
	}
	mustClick(t, tt, "移除 chrome-use")
	tt.Frame()
	mustLabel(t, tt, "只是不再给 Heya 用，原来的文件夹不动。从下一个新任务起生效。")
	mustClick(t, tt, "确认移除")
	tt.Frame()
	if len(d.removed) != 1 || d.removed[0] != "chrome-use" {
		t.Fatalf("removed %q", d.removed)
	}
	// 问 AI: a task that names the skill and its folder, opened in the main window.
	// What the new-task form holds for its one next task stays for that task.
	none := "none"
	h.a.newAllow = map[string]*string{"review": &none}
	openSkill(t, tt, "own-skill")
	mustClick(t, tt, "让 Agent 介绍和修改 own-skill")
	tt.Frame()
	if hasLabel(tt, "技能详情 own-skill") {
		t.Fatal("the details stayed open over the conversation")
	}
	h.api.mu.Lock()
	creates := append([]heyaapi.CreateTaskRequest(nil), h.api.creates...)
	h.api.mu.Unlock()
	if len(creates) != 1 || !strings.Contains(creates[0].Prompt, "「own-skill」") || !strings.Contains(creates[0].Prompt, "/Users/x/.heya/skills/own-skill") {
		t.Fatalf("the task: %+v", creates)
	}
	if creates[0].Allow != nil || creates[0].Lock != nil || len(h.a.newAllow) != 1 {
		t.Fatalf("took the form's one-task choices: %+v", creates[0])
	}

	if h.a.sel != taskSel(7) {
		t.Fatalf("not in the task: %q", h.a.sel)
	}
	openSkill(t, tt, "own-skill")
	mustClick(t, tt, "让 Agent 介绍和修改 own-skill")
	tt.Frame()
	h.api.mu.Lock()
	createCount := len(h.api.creates)
	h.api.mu.Unlock()
	if createCount != 2 {
		t.Fatalf("asking again created %d tasks in total, want 2", createCount)
	}

	// One not on this Mac's disk as far as Heya knows (an older heya): no button.
	openSkill(t, tt, "store-skill")
	if hasLabel(tt, "让 Agent 介绍和修改 store-skill") {
		t.Fatal("asks about a skill with no folder")
	}
}

//: 精选 lists only what is not
// installed, and a skill of the person's own of that name counts as installed.
func TestSkillFeaturedListsOnlyWhatIsNotInstalled(t *testing.T) {
	d := skillFixture()
	d.list.Available = append(d.list.Available, heyaapi.SkillCatalogEntry{Name: "Own-Skill", Title: "同名的精选", Description: "和自己加的同名", Version: 1})
	h, tt := readySkills(t, d)
	mustLabel(t, tt, "纯文字方法")
	for _, gone := range []string{"同名的精选", "store-skill", "own-skill"} {
		if hasLabel(tt, gone) {
			t.Errorf("精选 shows %s, which is installed", gone)
		}
	}
	// All of the shelf installed: said so, not "nothing to install yet".
	fetched := "2026-11-12T00:00:00Z"
	d.mu.Lock()
	d.list.Available = d.list.Available[1:]
	d.list.Catalog.FetchedAt = &fetched
	d.mu.Unlock()
	h.a.state.RefreshSkills(context.Background())
	tt.Frame()
	// Nothing left to install: the page shows 在用 rather than one grey line ( 实机)…
	mustLabel(t, tt, "store-skill")
	mustLabel(t, tt, "有新版 2")
	// …decided once: 精选 having something again later does not move the page.
	d.mu.Lock()
	d.list.Available = append(d.list.Available, heyaapi.SkillCatalogEntry{Name: "late-skill", Title: "后来上架的", Description: "刷新后才有", Version: 1})
	d.mu.Unlock()
	h.a.state.RefreshSkills(context.Background())
	tt.Frame()
	mustLabel(t, tt, "store-skill")
	d.mu.Lock()
	d.list.Available = d.list.Available[:len(d.list.Available)-1]
	d.mu.Unlock()
	h.a.state.RefreshSkills(context.Background())
	tt.Frame()
	// …and 精选 picked by hand still says why it is empty.
	mustClick(t, tt, "精选")
	tt.Frame()
	mustLabel(t, tt, "精选技能都已安装")
	if hasLabel(tt, "store-skill") {
		t.Fatal("picking 精选 did not leave 在用")
	}
}

// The details: the facts are one row of cells, a long description folds, and × (named 关闭) shuts it.
func TestSkillDetailsFoldALongDescriptionAndShowTheFactsInARow(t *testing.T) {
	d := skillFixture()
	d.list.Installed[1].Description = strings.Repeat("一套做事的方法，", 30)
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "2")
	openSkill(t, tt, "store-skill")
	for _, want := range []string{"v1", "版本", "内容", "联网", "密钥", "更多", "名字：store-skill", "展开 ⌄"} {
		mustLabel(t, tt, want)
	}
	cloudShot(t, tt, "skill-detail")
	mustClick(t, tt, "展开 ⌄")
	tt.Frame()
	mustLabel(t, tt, "收起 ⌃")
	mustClick(t, tt, "关闭")
	tt.Frame()
	if hasLabel(tt, "技能详情 store-skill") {
		t.Fatalf("× left the details open, or left the description unfolded for the next time")
	}
	openSkill(t, tt, "store-skill")
	mustLabel(t, tt, "展开 ⌄")
	mustClick(t, tt, "关闭")
	tt.Frame()
	// A short description has nothing to unfold; what came from elsewhere says 来源, not a version.
	openSkill(t, tt, "own-skill")
	mustLabel(t, tt, "来源")
	for _, wrong := range []string{"展开 ⌄", "版本"} {
		if hasLabel(tt, wrong) {
			t.Errorf("the details of a short skill of the person's own show %q", wrong)
		}
	}
}

//: one list by name, each card with a grey word of where it came from; Heya's own
// has nothing to switch off or remove, and a borrowed one is only ever stopped being used.
func TestSkillsOneListWithSourcesAndBuiltinIsNotRemovable(t *testing.T) {
	d := skillRichFixture()
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "4")
	for _, text := range []string{"Heya 在用的 4", "自己加的", "精选", "自带", "来自 Claude Code", "heya-use", "borrowed-skill"} {
		mustLabel(t, tt, text)
	}
	openSkill(t, tt, "heya-use")
	mustLabel(t, tt, "Heya 自带，每个新任务都会带上，不能卸载，也不能关。")
	mustLabel(t, tt, "来源：自带")
	for _, wrong := range []string{"卸载 heya-use", "删除 heya-use", "移除 heya-use", "不给 Heya 用 heya-use", "技能开关 heya-use", "让 Agent 介绍和修改 heya-use"} {
		if hasLabel(tt, wrong) {
			t.Errorf("Heya's own skill offers %q", wrong)
		}
	}
	mustClick(t, tt, "关闭")
	tt.Frame()
	// A borrowed one says where it came from; its button is 不给 Heya 用, and that is all it does.
	openSkill(t, tt, "borrowed-skill")
	mustLabel(t, tt, "这个技能装在别的程序里，Heya 只是借用；不给 Heya 用不会删掉原来的文件夹。")
	mustLabel(t, tt, "来源：Claude Code")
	mustClick(t, tt, "不给 Heya 用 borrowed-skill")
	tt.Frame()
	mustLabel(t, tt, "不再让 Heya 用「borrowed-skill」？")
	mustLabel(t, tt, "只删 Heya 这边加的链接，原来的文件夹不动。从下一个新任务起生效。")
	mustClick(t, tt, "不给 Heya 用")
	tt.Frame()
	if !reflect.DeepEqual(d.unborrowed, []string{"borrowed-skill"}) || len(d.removed) != 0 {
		t.Fatalf("unborrowed %q, removed %q; texts %q", d.unborrowed, d.removed, tt.Texts())
	}
}

//: the other programs' skills are one folded row; a search with a hit in it unfolds
// it, and giving one to Heya moves it into the list above.
func TestSkillsElsewhereFoldsAndGivesToHeya(t *testing.T) {
	d := skillRichFixture()
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "4")
	for _, text := range []string{"这台电脑上还有 2 个技能没给 Heya 用", "Claude Code、Codex 等程序里装的，打开开关就给 Heya 用，原来的程序照常能用"} {
		mustLabel(t, tt, text)
	}
	if hasLabel(tt, "给 Heya 用 example-skill") || hasLabel(tt, "another program's method") {
		t.Fatal("the other programs' skills are unfolded by default")
	}
	mustClick(t, tt, "这台电脑上还有 2 个技能没给 Heya 用")
	tt.Frame()
	for _, text := range []string{"给 Heya 用 example-skill", "来自 Codex", "another program's method", "来自 通用目录"} {
		mustLabel(t, tt, text)
	}
	mustClick(t, tt, "给 Heya 用 example-skill")
	tt.Frame()
	if !reflect.DeepEqual(d.borrowed, []string{"example-skill"}) {
		t.Fatalf("borrowed %q", d.borrowed)
	}
	mustLabel(t, tt, "Heya 在用的 5")
	if hasLabel(tt, "给 Heya 用 example-skill") {
		t.Fatal("a skill given to Heya is still offered below")
	}
}

//: one search covers both parts; a part with no hit is not drawn, and a search with a
// hit below unfolds it without a click.
func TestSkillsSearchCoversBothParts(t *testing.T) {
	d := skillRichFixture()
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "4")
	searchSkills(t, tt, "example-skill")
	mustLabel(t, tt, "给 Heya 用 example-skill")
	if hasText(tt, "Heya 在用的") || hasLabel(tt, "详情 own-skill") {
		t.Fatal("a search that matches only below still draws the list above")
	}
	searchSkills(t, tt, "own-skill")
	mustLabel(t, tt, "详情 own-skill")
	if hasText(tt, "这台电脑上还有") || hasLabel(tt, "给 Heya 用 example-skill") {
		t.Fatal("a search that matches only above still draws the part below")
	}
	searchSkills(t, tt, "没有这个")
	mustLabel(t, tt, "没有找到「没有这个」")
	if hasText(tt, "Heya 在用的") || hasText(tt, "这台电脑上还有") {
		t.Fatal("a search with no match still draws a part")
	}
}

//: a search opens the other programs' row by itself (a hit is why the part is drawn),
// and the row still folds it for that search. A new search opens it again.
func TestSkillsSearchElsewhereRowFoldsAndReopens(t *testing.T) {
	d := skillRichFixture()
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "4")
	searchSkills(t, tt, "skill")
	mustLabel(t, tt, "给 Heya 用 example-skill")
	mustLabel(t, tt, "还有 2 个匹配的技能没给 Heya 用")
	mustClick(t, tt, "还有 2 个匹配的技能没给 Heya 用")
	tt.Frame()
	if hasLabel(tt, "给 Heya 用 example-skill") {
		t.Fatal("the row did not fold while searching")
	}
	mustLabel(t, tt, "还有 2 个匹配的技能没给 Heya 用")
	mustClick(t, tt, "还有 2 个匹配的技能没给 Heya 用")
	tt.Frame()
	mustLabel(t, tt, "给 Heya 用 example-skill")
	// Another search is another list: folded for the first one, open for this one.
	searchSkills(t, tt, "shared")
	mustLabel(t, tt, "给 Heya 用 shared-skill")
}

//: Heya's own skills (by group or by origin) have no remove, uninstall, take-back or
// switch in their details; only the note saying they are Heya's own.
func TestSkillBuiltinDetailsDrawNoDeleteUninstallOrSwitch(t *testing.T) {
	d := skillFixture()
	d.list.Installed = append(d.list.Installed,
		heyaapi.InstalledSkill{Name: "heya-use", Description: "how to use Heya", Group: "builtin", Enabled: true, Origin: heyaapi.SkillOrigin{Kind: "builtin"}},
		heyaapi.InstalledSkill{Name: "english-course", Description: "build a course", Group: "own", Enabled: true, Origin: heyaapi.SkillOrigin{Kind: "builtin"}})
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "4")
	for _, name := range []string{"heya-use", "english-course"} {
		openSkill(t, tt, name)
		mustLabel(t, tt, "Heya 自带，每个新任务都会带上，不能卸载，也不能关。")
		for _, wrong := range []string{"卸载 " + name, "删除 " + name, "移除 " + name, "不给 Heya 用 " + name, "技能开关 " + name, "更新 " + name} {
			if hasLabel(tt, wrong) {
				t.Errorf("Heya's own %s offers %q", name, wrong)
			}
		}
		mustClick(t, tt, "关闭")
		tt.Frame()
	}
}

// Offline shots of the installed page, folded and unfolded: HEYA_SHOT=<dir> go test -run TestSkillInstalledShots.
func TestSkillInstalledShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("set HEYA_SHOT to save the pictures")
	}
	d := skillRichFixture()
	_, tt := readySkills(t, d)
	showInstalled(t, tt, "4")
	cloudShot(t, tt, "skills-installed-collapsed")
	mustClick(t, tt, "这台电脑上还有 2 个技能没给 Heya 用")
	tt.Frame()
	cloudShot(t, tt, "skills-installed-expanded")
	mustClick(t, tt, "＋ 添加技能")
	tt.Frame()
	cloudShot(t, tt, "skills-add")
}
