package main

import (
	"pal/apps/mac/internal/pages/appearance"
	"pal/apps/mac/internal/pages/checkup"
	"pal/apps/mac/internal/pages/cloudusers"
	"pal/apps/mac/internal/pages/devices"
	"pal/apps/mac/internal/pages/division"
	"pal/apps/mac/internal/pages/github"
	"pal/apps/mac/internal/pages/highlights"
	"pal/apps/mac/internal/pages/outputs"
	"pal/apps/mac/internal/pages/permissions"
	"pal/apps/mac/internal/pages/projects"
	"pal/apps/mac/internal/pages/providers"
	"pal/apps/mac/internal/pages/research"
	"pal/apps/mac/internal/pages/shortcuts"
	"pal/apps/mac/internal/pages/skills"
	"pal/apps/mac/internal/pages/today"
	"pal/apps/mac/internal/pages/todos"
	"pal/apps/mac/internal/pages/toolkit"
	"pal/apps/mac/internal/pages/usage"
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
