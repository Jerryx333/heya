package main

import (
	"heya/apps/desktop/internal/pages/appearance"
	"heya/apps/desktop/internal/pages/checkup"
	"heya/apps/desktop/internal/pages/cloudusers"
	"heya/apps/desktop/internal/pages/devices"
	"heya/apps/desktop/internal/pages/division"
	"heya/apps/desktop/internal/pages/github"
	"heya/apps/desktop/internal/pages/highlights"
	"heya/apps/desktop/internal/pages/outputs"
	"heya/apps/desktop/internal/pages/permissions"
	"heya/apps/desktop/internal/pages/projects"
	"heya/apps/desktop/internal/pages/providers"
	"heya/apps/desktop/internal/pages/research"
	"heya/apps/desktop/internal/pages/shortcuts"
	"heya/apps/desktop/internal/pages/skills"
	"heya/apps/desktop/internal/pages/today"
	"heya/apps/desktop/internal/pages/todos"
	"heya/apps/desktop/internal/pages/toolkit"
	"heya/apps/desktop/internal/pages/usage"
)

type pageSet struct {
	providersPage     *providers.Page
	division          *division.Page
	devices           *devices.Page
	shortcutPage      *shortcuts.Page
	generalAppearance *appearance.Page
	aiUsage           *usage.Page
	highlights        *highlights.Page
	today             *today.Page
	files             *outputs.Page
	projects          *projects.Page
	todos             *todos.Page
	research          *research.Page
	toolkit           *toolkit.Page
	checkup           *checkup.Page
	permissions       *permissions.Page
	github            *github.Page
	skills            *skills.Page
	cloudUsers        *cloudusers.Page // 所有用户, on the owner's Mac only.
}

func (a *App) newPages() {
	a.providersPage = providers.New(providersHost{a})
	a.division = division.New(divisionHost{a})
	a.devices = devices.New(devicesHost{a})
	a.shortcutPage = shortcuts.New(shortcutsHost{a})
	a.generalAppearance = appearance.New(appearanceHost{a})
	a.aiUsage = usage.New(usageHost{a})
	a.highlights = highlights.New(highlightsHost{a})
	a.today = today.New(todayHost{a})
	a.files = outputs.New(outputsHost{a})
	a.projects = projects.New(projectsHost{a.state, a})
	a.todos = todos.New(todosHost{a})
	a.research = research.New(researchHost{a.state, a})
	a.toolkit = toolkit.New(toolkitHost{a})
	a.checkup = checkup.New(checkupHost{a})
	a.permissions = permissions.New(permissionsHost{a})
	a.github = github.New(githubHost{a})
	a.skills = skills.New(skillsHost{a})
	a.cloudUsers = cloudusers.New(cloudUsersHost{a})
}
