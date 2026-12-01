package firstrun

// A relay, or a model maker's own API, instead of the agent's sign-in (//): the friend picks a maker (or types a relay's address) and
// gives a key; the guide tries them before it installs anything, and heya gets
// them from `heya init --api-base … --api-key-stdin` (its agent.api). The key
// goes on standard input, never on a command line, on the page or in a log.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/egoist/mygo/i18n"
	"io"
	"net"
	"net/http"
	"net/url"
	"heya/apps/desktop/locales"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

// Endpoint is one address of a model maker's, with the models Claude Code
// uses there ("[1m]" is Claude Code's mark for a million-token context).
type Endpoint struct {
	Name              string // the plan and region, for the page; "" when there is one
	BaseURL           string
	Model, SmallModel string
}

// Provider is a model maker whose own API Claude Code can use. A key works at
// one of its endpoints only (its plan's and region's), which the guide finds
// by trying them in turn. From each maker's Claude Code page, read 2026-11-06.
type Provider struct {
	ID, Label string
	Endpoints []Endpoint
}

var Providers = []Provider{
	{ID: "kimi", Label: "Kimi", Endpoints: []Endpoint{ // l10n:content 产品名和安装命令不翻译
		{"@firstrunPlatformChina", "https://api.moonshot.cn/anthropic", "kimi-k3[1m]", "kimi-k2.7-code"},
		{"@firstrunKimiChina", "https://api.kimi.com/coding", "k3.1-pro", "k3.1-pro"},
		{"@firstrunPlatformInternational", "https://api.moonshot.ai/anthropic", "kimi-k3[1m]", "kimi-k2.7-code"},
		{"@firstrunKimiInternational", "https://api.kimi.ai/coding", "k3.1-pro", "k3.1-pro"},
	}},
	{ID: "glm", Label: "智谱 GLM", Endpoints: []Endpoint{ // l10n:content 品牌名不翻译
		{"@firstrunChina", "https://open.bigmodel.cn/api/anthropic", "glm-5.3[1m]", "glm-5.3-flash[1m]"},
		{"@firstrunZai", "https://api.z.ai/api/anthropic", "glm-5.3[1m]", "glm-5.3-flash[1m]"},
	}},
	{ID: "deepseek", Label: "DeepSeek", Endpoints: []Endpoint{ // l10n:content 产品名和安装命令不翻译
		{"", "https://api.deepseek.com/anthropic", "deepseek-flash[1m]", "deepseek-flash"},
	}},
	{ID: "qwen", Label: "通义千问", Endpoints: []Endpoint{ // l10n:content 品牌名不翻译
		{"@firstrunCodingChina", "https://coding.dashscope.aliyuncs.com/apps/anthropic", "qwen3.7-plus", "qwen3.7-plus"},
		{"@firstrunPayChina", "https://dashscope.aliyuncs.com/apps/anthropic", "qwen3.7-max", "qwen3.6-flash"},
		{"@firstrunTokenChina", "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic", "auto", "qwen3.6-flash"},
		{"@firstrunCodingInternational", "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic", "qwen3.7-plus", "qwen3.7-plus"},
		{"@firstrunPayInternational", "https://dashscope-intl.aliyuncs.com/apps/anthropic", "qwen3.7-max", "qwen3.6-flash"},
		{"@firstrunTokenInternational", "https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic", "auto", "qwen3.6-flash"},
	}},
	{ID: "minimax", Label: "MiniMax", Endpoints: []Endpoint{ // l10n:content 产品名和安装命令不翻译
		{"@firstrunChina", "https://api.minimax.cn/anthropic", "MiniMax-M3.1-Flash[1m]", "MiniMax-M3.1-Flash[1m]"},
		{"@firstrunInternational", "https://api.minimax.io/anthropic", "MiniMax-M3.1-Flash[1m]", "MiniMax-M3.1-Flash[1m]"},
	}},
}

// providerText resolves endpoint labels when a provider is used, not at init.
func providerText(p Provider) Provider {
	p.Endpoints = append([]Endpoint(nil), p.Endpoints...)
	p.Label = providerLabel(p.Label)
	for i := range p.Endpoints {
		p.Endpoints[i].Name = providerLabel(p.Endpoints[i].Name)
	}
	return p
}
func providerLabel(key string) string {
	if strings.HasPrefix(key, "@") {
		return locales.Catalog.Format(i18n.Locale(), strings.TrimPrefix(key, "@"), nil)
	}
	return key
}

// ProviderByID is the maker of that ID.
func ProviderByID(id string) (Provider, bool) {
	for _, p := range Providers {
		if p.ID == id {
			return providerText(p), true
		}
	}
	return Provider{}, false
}

// APIChoice is what the friend filled in: a maker (Provider, Claude Code
// only), or a relay's address (BaseURL); Model, when set, is used instead of
// the maker's (or, for a relay, instead of the agent's own default).
type APIChoice struct {
	Agent    Agent
	Provider string
	BaseURL  string
	Model    string
	Key      string
}

// apiSetup is what heya gets once the choice answered.
type apiSetup struct {
	baseURL, model, smallModel, key string
	via                             string // what answered, for the page
}

// verdict is what one try's answer says.
type verdict int

const (
	reached     verdict = iota // it took the key: the agent's own requests will do
	wrongKey                   // 401 or 403: not this key (or not here)
	wrongModel                 // it named the model
	notFound                   // 404: nothing at this path
	limited                    // 429: the key is good, the quota is not
	unreachable                // no answer at all
	troubled                   // 5xx: wrong on its side, or a model it has not that it cannot say so of
	otherClient                // it takes only Claude Code itself (or Codex): not this try's way of asking
	failed                     // anything else
)

// connect tries the choice: each of the maker's endpoints in turn (a key one
// does not know may be another's), or the relay's address, and the same with
// /v1 dropped (Claude Code adds it) or added (codex does not) when nothing is
// there, as people write it either way.
func (g *Guide) connect(ctx context.Context, c APIChoice) (*apiSetup, error) {
	return connectAPI(ctx, c, func(line string) { g.update(func(s *Snapshot) { s.Line = line }) })
}

// APIResult is what answered a choice: the address, the models the agent
// takes there ("" for its own), and what answered, for the page.
type APIResult struct{ BaseURL, Model, SmallModel, Via string }

func (r APIResult) AccountModel() string {
	if small := strings.TrimSpace(r.SmallModel); small != "" {
		return small
	}
	return strings.TrimSpace(r.Model)
}

func (s apiSetup) accountModel() string {
	return (APIResult{Model: s.model, SmallModel: s.smallModel}).AccountModel()
}

func (c APIChoice) HasAccountModel() bool {
	if strings.TrimSpace(c.Model) != "" {
		return true
	}
	provider, ok := ProviderByID(c.Provider)
	if !ok || c.Agent != Claude {
		return false
	}
	for _, endpoint := range provider.Endpoints {
		if (APIResult{Model: endpoint.Model, SmallModel: endpoint.SmallModel}).AccountModel() == "" {
			return false
		}
	}
	return len(provider.Endpoints) > 0
}

// ConnectAPI tries a choice as the first-run guide does, for Settings' AI
// accounts: progress gets "正在试 …" lines; the error says what is wrong.
func ConnectAPI(ctx context.Context, c APIChoice, progress func(string)) (APIResult, error) {
	var rendered func(string)
	if progress != nil {
		rendered = func(line string) { progress(locales.Text(line)) }
	}
	setup, err := connectAPI(ctx, c, rendered)
	if err != nil {
		return APIResult{}, err
	}
	result := APIResult{BaseURL: setup.baseURL, Model: setup.model, SmallModel: setup.smallModel, Via: setup.via}
	if setup.accountModel() == "" {
		return APIResult{}, locales.NewError("accountsModelHint")
	}
	return result, nil
}

func connectAPI(ctx context.Context, c APIChoice, progress func(string)) (*apiSetup, error) {
	key := strings.TrimSpace(c.Key)
	// Keys are letters, digits and signs; anything else came along in the
	// copying (and would make half the key, which echoes counts in bytes, more
	// than half its characters; codex-sol).
	if key == "" || strings.ContainsFunc(key, func(r rune) bool { return r <= ' ' || r >= 0x7f }) || len(key) > 1000 {
		return nil, locales.NewError("firstrunKeyInvalid")
	}
	model := strings.TrimSpace(c.Model)
	if strings.ContainsAny(model, " \t\r\n") || len(model) > 100 {
		return nil, locales.NewError("firstrunModelWhitespace")
	}
	// pi runs only the model it is given, on a relay's (or maker's) address.
	if c.Agent == Pi && (model == "" || c.Provider != "") {
		return nil, locales.NewError("accountsPiModelRequired")
	}
	type try struct{ via, base, model, small string }
	var tries []try
	label := ""
	if c.Provider != "" {
		p, ok := ProviderByID(c.Provider)
		if !ok || c.Agent != Claude {
			return nil, locales.NewError("firstrunClaudeOnly")
		}
		label = p.Label
		for _, e := range p.Endpoints {
			t := try{via: strings.TrimSpace(p.Label + " " + e.Name), base: e.BaseURL, model: e.Model, small: e.SmallModel}
			if model != "" {
				t.model = model
			}
			tries = append(tries, t)
		}
	} else {
		base, err := relayBase(c.BaseURL)
		if err != nil {
			return nil, err
		}
		// Claude Code adds /v1/messages itself: an address that ends in /v1 is most
		// likely one written for another tool, so it goes second.
		if other := strings.TrimSuffix(base, "/v1"); c.Agent == Claude && other != base {
			tries = append(tries, try{via: hostOf(other), base: other, model: model})
		}
		tries = append(tries, try{via: hostOf(base), base: base, model: model})
		if (c.Agent == Codex || c.Agent == Pi) && !strings.HasSuffix(base, "/v1") {
			tries = append(tries, try{via: hostOf(base), base: base + "/v1", model: model})
		}
	}
	var keyRefused, gone, down []string
	trouble := false
	for _, t := range tries {
		progress(locales.Message("firstrunTrying", t.via))
		v, detail := check(ctx, c.Agent, t.base, t.model, key)
		// A relay for Claude Code only takes nothing but Claude Code's own
		// requests (sub2api: its system prompt and metadata, or the one-token
		// haiku it checks a connection with), and says so of a try with the
		// friend's model (sub2api: 503, "only allows Claude Code clients"). Tried
		// again as Claude Code checks, it tells the key; the model is then the
		// friend's word. Only when it says so: the same 503 without it is no
		// account for that model (codex-sol).
		if v == otherClient && c.Agent == Claude && label == "" && model != "" {
			if again, _ := check(ctx, c.Agent, t.base, "", key); again == reached {
				v = reached
			}
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		switch {
		case v == reached, v == wrongModel && model == "" && c.Provider == "":
			// A relay asked for no model of the friend's: the agent names its own.
			return &apiSetup{baseURL: t.base, model: t.model, smallModel: t.small, key: key, via: t.via}, nil
		case v == wrongModel:
			return nil, locales.NewError("firstrunModelUnavailable", t.via, t.model, orNone(detail))
		case v == limited:
			return nil, locales.NewError("firstrunQuotaLimited", t.via, orNone(detail))
		case v == wrongKey:
			keyRefused = append(keyRefused, locales.FirstrunEndpointDetail(t.via, orNone(detail)))
		case v == notFound:
			gone = append(gone, t.base)
		default:
			trouble = trouble || v == troubled
			down = append(down, locales.FirstrunEndpointDetail(t.via, orNone(detail)))
		}
	}
	switch {
	case len(keyRefused) > 0 && label != "":
		return nil, locales.NewError("firstrunProviderKeyRefused", label, len(tries), keyRefused[0])
	case len(keyRefused) > 0:
		return nil, locales.NewError("firstrunKeyRefused", keyRefused[0])
	case len(down) > 0 && trouble && model == "" && label == "":
		// What a relay fails on may be the agent's model, which it has not.
		return nil, locales.NewError("firstrunRelayDown", down[0])
	case len(down) > 0:
		return nil, locales.NewError("firstrunEndpointDown", down[0])
	}
	return nil, locales.NewError("firstrunEndpointMissing", strings.Join(gone, locales.CommonListSeparator()), c.Agent.Tool().Label)
}

func orNone(detail string) string {
	if detail == "" {
		return locales.FirstrunNoDetail()
	}
	return detail
}

// relayBase is the address as the agent takes it: http(s), no user, query or
// fragment, no slash at the end.
func relayBase(text string) (string, error) {
	text = strings.TrimRight(strings.TrimSpace(text), "/")
	u, err := url.Parse(text)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || strings.ContainsAny(text, "?# \t") || len(text) > 300 {
		return "", locales.NewError("firstrunAddressInvalid")
	}
	return text, nil
}

func hostOf(base string) string {
	if u, err := url.Parse(base); err == nil && u.Host != "" {
		return u.Host
	}
	return base
}

// A try with no model of the friend's asks as the agent the guide installs
// would (Claude Code 2.1.318, codex 0.167, read 2026-11-06): Claude Code
// checks a connection with one token of its haiku, codex asks for its default
// model, and each says who it is. Relays for those agents only (sub2api's
// Claude Code and Codex checks) take nothing else, and one failed on a model
// it no longer has (502 for gpt-5-codex), so these follow the agents. Any
// answer about the model still shows the key was taken.
const (
	probeClaudeModel = "claude-haiku-5-5"
	probeCodexModel  = "gpt-6.1-sol"
	claudeAgent      = "claude-cli/2.1.318 (external, cli)"
	codexAgent       = "codex_cli_rs/0.167.0"
	codexOriginator  = "codex_cli_rs"
)

var (
	modelWords = regexp.MustCompile(`(?i)\bmodels?\b|模型`) // l10n:content 匹配服务端发来的文字
	// The client it lets in, said outright: "only allows Claude Code clients"
	// (sub2api), "only Claude Code clients are allowed", "Claude Code clients
	// only" where the sentence ends, "仅允许 Claude Code 使用"; not Claude Code's
	// access, quota or plan, which may name its clients too ("Claude Code
	// clients only have a daily quota of…", codex-sol).
	clientOnly = regexp.MustCompile(`(?i)\bonly\s+allows?\s+(the\s+)?(official\s+)?(claude[ _-]?code|codex)\b|` +
		`\bonly\s+(the\s+)?(official\s+)?(claude[ _-]?code|codex)\s+(cli\s+)?clients?\s+(are\s+)?(allowed|permitted|supported)\b|` +
		`\b(claude[ _-]?code|codex)\s+(cli\s+)?clients?\s+only\s*([^\sA-Za-z0-9]|$)|(仅|只)(允许|支持|限)[^。；;.,，]{0,8}(claude[ _-]?code|codex)`) // l10n:content 匹配服务端发来的文字
	keyWords = regexp.MustCompile(`(?i)api[ _-]?key|\btoken\b|\bauth|unauthori[sz]ed|forbidden|密钥|令牌|鉴权|认证|身份`) // l10n:content 匹配服务端发来的文字
	// What JSON writes with a backslash; the two halves of a character past
	// the first 65536 together first.
	escaped = regexp.MustCompile(`\\(?:u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|["\\/bfnrt])`)
)

// checkClient waits long enough for a thinking model's first words, and
// follows no redirect: X-Api-Key would go along to another host (Go drops
// only Authorization there), and https could turn into http (codex-sol).
var checkClient = &http.Client{Timeout: 30 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// check sends the smallest request the agent would (Claude Code: the Messages
// API; codex: the Responses API) with the key as each sends it, and reads the
// answer. The key never comes back in what it says.
func check(ctx context.Context, agent Agent, base, model, key string) (verdict, string) {
	var target string
	var body map[string]any
	switch agent {
	case Pi:
		// pi asks the way OpenAI's Chat Completions does (its provider api "openai-completions").
		target, body = base+"/chat/completions", map[string]any{"model": model, "max_tokens": 16,
			"messages": []map[string]string{{"role": "user", "content": "Reply OK"}}}
	case Codex:
		if model == "" {
			model = probeCodexModel
		}
		target, body = base+"/responses", map[string]any{"model": model, "input": "Reply OK", "max_output_tokens": 16}
	default:
		tokens := 16
		if model == "" {
			model, tokens = probeClaudeModel, 1
		}
		target, body = base+"/v1/messages", map[string]any{"model": strings.TrimSuffix(model, "[1m]"), "max_tokens": tokens,
			"messages": []map[string]string{{"role": "user", "content": "Reply OK"}}}
	}
	data, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(data))
	if err != nil {
		return unreachable, locales.FirstrunBadAddress()
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	if agent == Claude {
		// Claude Code's apiKeyHelper sends the key both ways (heya agent/api.ts).
		req.Header.Set("X-Api-Key", key)
		req.Header.Set("Anthropic-Version", "2023-06-01")
		req.Header.Set("User-Agent", claudeAgent)
	} else if agent == Codex {
		req.Header.Set("User-Agent", codexAgent)
		req.Header.Set("Originator", codexOriginator)
	}
	resp, err := checkClient.Do(req)
	if err != nil {
		// What went wrong may quote the answer: a status line it could not read.
		said := netWords(err)
		if echoes(said, key) {
			said = locales.FirstrunErrorSecretHidden()
		}
		return unreachable, said
	}
	defer resp.Body.Close()
	const most = 64 << 10
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, most))
	// What it says is read whole (a reason past where it is cut short still
	// counts) and shown short; not shown at all when it says the key back. An
	// answer cut where the reading stopped is neither read nor shown: its
	// status still tells what happened (codex-sol).
	var answer map[string]any
	full, said := "", ""
	if len(raw) < most {
		if json.Unmarshal(raw, &answer) != nil {
			answer = nil
		}
		full = saying(raw)
		said = brief(full)
		if echoes(string(raw), key) {
			said = locales.FirstrunResponseSecretHidden()
		}
	}
	switch code := resp.StatusCode; {
	case code >= 200 && code < 300:
		if answer == nil && len(raw) == most {
			return failed, locales.FirstrunResponseTooLong()
		}
		if answer == nil {
			return failed, locales.FirstrunResponseWebpage()
		}
		// 智谱 answers a request it refuses with 200 and success false.
		if answer["success"] == false || answer["error"] != nil || answer["type"] == "error" {
			if says(keyWords, full) {
				return wrongKey, said
			}
			return failed, said
		}
		// What the agent reads back: a message's content, a response's output.
		if _, ok := answer["content"].([]any); agent == Claude && !ok {
			return failed, locales.FirstrunClaudeResponseInvalid()
		}
		if _, ok := answer["output"].([]any); agent == Codex && !ok {
			return failed, locales.FirstrunCodexResponseInvalid()
		}
		if _, ok := answer["choices"].([]any); agent == Pi && !ok {
			return failed, locales.AccountsPiResponseInvalid()
		}
		return reached, ""
	case code >= 300 && code < 400:
		// Where to only, never the rest of it, which is the other side's to fill;
		// not even that when it carries the key.
		if u, err := url.Parse(resp.Header.Get("Location")); err == nil && u.Host != "" && (u.Scheme == "https" || u.Scheme == "http") && !echoes(u.Scheme+"://"+u.Host, key) {
			return failed, locales.FirstrunRedirect(u.Scheme + "://" + u.Host)
		}
		return failed, locales.FirstrunRedirectElsewhere()
	case code == 401:
		return wrongKey, said
	case code == 429:
		return limited, said
	// Read in full, as shown it may be cut short or held back; one that minds
	// the key as well is the key's.
	case says(clientOnly, full) && !says(keyWords, full):
		return otherClient, said
	// A refusal that names the model is still a refusal.
	case code == 403 && (says(keyWords, full) || !says(modelWords, full)):
		return wrongKey, said
	// The two answers taken as the API's own below say so in its own way, which
	// a page or service at a wrong address does not; one that minds the key as
	// well is not about the model alone, and taken as connected it would let a
	// wrong key through (codex-sol). A model's name with such a word in it
	// (token-…) is then taken as the key's: stopped, with the reason shown.
	case says(modelWords, full) && !says(keyWords, full) && apiError(answer):
		return wrongModel, said
	case code == 404 || code == 405:
		return notFound, said
	case (code == 400 || code == 422) && says(keyWords, full):
		return wrongKey, said
	case (code == 400 || code == 422) && apiError(answer):
		// It read the request past the key, and what it minds in the smallest
		// request (a thinking model's tokens) the agent's own will not have.
		return reached, said
	case code >= 500:
		return troubled, strings.TrimSpace(fmt.Sprintf("HTTP %d %s", code, said))
	default:
		return failed, strings.TrimSpace(fmt.Sprintf("HTTP %d %s", code, said))
	}
}

// apiError is an error answer as model APIs give one: an error object
// (Anthropic, OpenAI and the relays like them, 智谱, Kimi), or a type beside
// the message (通义千问's DashScope).
func apiError(answer map[string]any) bool {
	if _, ok := answer["error"].(map[string]any); ok {
		return true
	}
	_, typed := answer["type"].(string)
	_, says := answer["message"].(string)
	return typed && says
}

// saying is the message in an error answer, the usual places in a JSON
// object, else the first line of the text, on one line.
func saying(raw []byte) string {
	var answer map[string]any
	text := ""
	if json.Unmarshal(raw, &answer) == nil {
		if e, ok := answer["error"].(map[string]any); ok {
			text, _ = e["message"].(string)
		}
		for _, key := range []string{"error", "message", "msg", "detail"} {
			if s, ok := answer[key].(string); ok && text == "" {
				text = s
			}
		}
	} else if !bytes.Contains(raw, []byte("<")) {
		text, _, _ = strings.Cut(string(raw), "\n")
	}
	return strings.Join(strings.Fields(text), " ")
}

// echoes tells whether text says back half the key or more (8 characters at
// least, or all of a shorter one), in any way it can be read here: in any of
// its readings, with or without its spaces and line breaks; or may, written
// over more times than are read here. What it says is then not shown at all,
// as hiding the key in what is shown had too many ways around it (codex-sol
//, rounds four to nine). A start and end the way services mask a key
// (sk-proj-…abcd) is less than half. Other ways of writing it (URL encoding,
// base64) are not looked for.
func echoes(text, key string) bool {
	if key == "" {
		return false
	}
	part := max(min(8, len(key)), (len(key)+1)/2)
	all, settled := readings(text)
	for _, reading := range all {
		for _, form := range []string{reading, strings.Join(strings.Fields(reading), "")} {
			for at := 0; at+part <= len(key); at++ {
				if strings.Contains(form, key[at:at+part]) {
					return true
				}
			}
		}
	}
	return !settled
}

// readings are the text as it is, then with what JSON writes with a backslash
// read, again while there is more (JSON inside JSON); settled when nothing is
// left to read within a few times. Unbounded, \u005c written over and over
// would take a reading for every few bytes.
func readings(text string) (all []string, settled bool) {
	all = []string{text}
	for range 8 {
		next := unescape(all[len(all)-1])
		if next == all[len(all)-1] {
			return all, true
		}
		all = append(all, next)
	}
	last := all[len(all)-1]
	return all, unescape(last) == last
}

// says tells whether any reading of text has the words: a reason inside
// another (a relay passing on what it was told) has its words written with
// escapes, 密钥 as \u5bc6\u94a5 (codex-sol). One written over more
// times than are read here may have them, and counts: the key words then win,
// so it never lets a key through as connected.
func says(words *regexp.Regexp, text string) bool {
	all, settled := readings(text)
	if !settled {
		return true
	}
	for _, reading := range all {
		if words.MatchString(reading) {
			return true
		}
	}
	return false
}

// unescape reads what JSON writes with a backslash, once.
func unescape(text string) string {
	return escaped.ReplaceAllStringFunc(text, func(s string) string {
		switch {
		case len(s) == 12:
			high, _ := strconv.ParseUint(s[2:6], 16, 16)
			low, _ := strconv.ParseUint(s[8:12], 16, 16)
			return string(utf16.DecodeRune(rune(high), rune(low)))
		case s[1] == 'u':
			n, _ := strconv.ParseUint(s[2:], 16, 16)
			return string(rune(n))
		}
		return map[byte]string{'"': `"`, '\\': `\`, '/': "/", 'b': "\b", 'f': "\f", 'n': "\n", 'r': "\r", 't': "\t"}[s[1]]
	})
}

// brief is a message as the guide shows it, short: only one that does not say
// the key back (echoes), so the cut never leaves a start of it.
func brief(text string) string {
	if utf8.RuneCountInString(text) > 160 {
		return string([]rune(text)[:160]) + "…"
	}
	return text
}

// netWords is why there was no answer, in a few words.
func netWords(err error) string {
	var dns *net.DNSError
	var timeout interface{ Timeout() bool }
	switch {
	case errors.As(err, &dns):
		return locales.FirstrunDNSFailed()
	case errors.As(err, &timeout) && timeout.Timeout():
		return locales.FirstrunResponseTimeout()
	case strings.Contains(err.Error(), "connection refused"):
		return locales.FirstrunConnectionRefused()
	case strings.Contains(err.Error(), "certificate"):
		return locales.FirstrunCertificateFailed()
	}
	var u *url.Error
	if errors.As(err, &u) {
		return u.Err.Error()
	}
	return err.Error()
}
