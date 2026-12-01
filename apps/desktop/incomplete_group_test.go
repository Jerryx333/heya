package main

import (
	"context"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: when only the waiting group of unfinished plans is open, it heads the
// column and shows why a pin or later failed, as Done does.
func TestOnlyIncompleteGroupShowsMarkError(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "计划未完的任务", Status: "idle", DisplayState: "waiting", Incomplete: true, CreatedAt: at(-30),
		Plan: &heyaapi.TaskPlan{Done: 1, Total: 2, Steps: []heyaapi.PlanStep{{Text: "一", Done: true}, {Text: "二"}}}}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.markError = "置顶没成功"
	tt := h.main(t)
	tt.Frame()
	tt.Frame()
	if !hasText(tt, "计划未完的任务") {
		t.Fatal("任务行没画出来")
	}
	if !hasText(tt, "置顶没成功") {
		t.Fatal("只有等待组时看不到置顶失败的原因")
	}
}

//: reading the Agent page again clears a conflict notice of an earlier save.
func TestAgentsConflictNoticeClearsOnReread(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	d := api.agentsData()
	d.mu.Lock()
	d.putErr = &heyaapi.Error{Status: 409, Code: "Conflict"}
	d.page.Rev = "elsewhere"
	d.mu.Unlock()
	mustClick(t, tt, "更换改东西首选")
	tt.Frame()
	pickSteps3(t, tt, "示例模型", "低")
	waitAgents(t, h)
	if !h.a.state.AgentsView().Conflict {
		t.Fatal("保存冲突后应先显示冲突提示")
	}
	d.mu.Lock()
	d.putErr = nil
	d.mu.Unlock()
	h.a.state.RefreshAgents(context.Background())
	tt.Frame()
	if h.a.state.AgentsView().Conflict || tt.HasText("别处刚改过，已刷新，请再改一次") {
		t.Fatal("重新读取后仍显示冲突提示")
	}
}
