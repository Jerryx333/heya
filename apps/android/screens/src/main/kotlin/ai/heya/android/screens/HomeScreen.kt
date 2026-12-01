package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeScreen(model: HeyaModel) {
    val home by model.services.tasks.home.collectAsStateWithLifecycle()
    val cards by model.services.cards.state.collectAsStateWithLifecycle()
    val work by model.operations.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.refreshHome() }
    PullToRefreshBox("home" in work.busy, model::refreshHome, Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize().testTag("home-list"), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item { FailureLine(home.failure, model::refreshHome) }
            item { HeyaButton(stringResource(R.string.new_task), { model.navigate("new") }, Modifier.fillMaxWidth(), primary = true) }
            if (home.stale) item { Loading() }
            if (home.needs.isNotEmpty()) {
                item { Heading(R.string.needs_you) }
                items(home.needs, key = { "need/${it.taskId}" }) { need ->
                    val card = cards.items.firstOrNull { it.key in need.cards }
                    val preview = when (val c = card?.content) {
                        is CardContent.Approval -> c.summary
                        is CardContent.Question -> c.question
                        is CardContent.Plan -> stringResource(R.string.plan)
                        else -> null
                    }
                    val title = need.task?.let { taskTitle(it) } ?: need.taskId?.let {
                        stringResource(R.string.task_number_status, it, stringResource(R.string.needs_you))
                    } ?: preview?.takeIf { it.isNotBlank() } ?: stringResource(R.string.needs_you)
                    HeyaCard(Modifier.clickable { model.navigate(need.taskId?.let { "task/$it" } ?: "cards") }.testTag("need-${need.taskId}")) {
                        val rowIcon = need.rowIcon
                        if (rowIcon != null) HomeTaskIcon(rowIcon)
                        else Icon(Icons.Default.Notifications, null, Modifier.size(20.dp))
                        Text(title, style = MaterialTheme.typography.titleMedium)
                        preview?.takeIf { it.isNotBlank() && it != title }?.let { Text(it) }
                        if (need.showsOwnerBadge) {
                            Text(stringResource(R.string.needs_you), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
            if (home.newReports.isNotEmpty()) {
                item { Heading(R.string.new_reports) }
                items(home.newReports, key = { "report/${it.id}" }) { TaskRow(it, model) }
            }
            item { Heading(R.string.tasks) }
            if (home.running.isEmpty() && home.done.isEmpty() && home.waiting.isEmpty() && home.later.isEmpty() && home.closed.isEmpty() && home.needs.isEmpty() && home.newReports.isEmpty() && !home.stale)
                item { Text(stringResource(R.string.no_tasks), Modifier.padding(vertical = 20.dp)) }
            for ((label, list) in listOf(R.string.running to home.running, R.string.done to home.done, R.string.later to home.later, R.string.waiting to home.waiting, R.string.closed to home.closed)) {
                if (list.isNotEmpty()) {
                    item { Heading(label) }
                    items(list, key = { "$label/${it.id}" }) { TaskRow(it, model) }
                }
            }
            item { HeyaButton(stringResource(R.string.refresh), model::refreshHome, busy = "home" in work.busy) }
        }
    }
}

@Composable
internal fun Heading(id: Int) { Text(stringResource(id), Modifier.padding(top = 12.dp, bottom = 2.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium) }

@Composable
private fun TaskRow(task: TaskSummary, model: HeyaModel) {
    HeyaCard(Modifier.clickable { model.navigate("task/${task.id}") }) {
        Text(taskTitle(task), style = MaterialTheme.typography.titleMedium)
        val icon = HomeProjection.rowIcon(task)
        if (icon == null) {
            StatusLine(task)
        } else {
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                HomeTaskIcon(icon)
                Text(stringResource(homeStatusText(task)), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium)
            }
        }
        val detail = task.waitingTitle?.takeIf { task.column == TaskColumn.WAITING && it.isNotBlank() } ?: task.step?.summary
        detail?.takeIf { it.isNotBlank() }?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

@Composable
private fun HomeTaskIcon(icon: TaskRowIcon) {
    val size = Modifier.size(18.dp)
    when (icon) {
        TaskRowIcon.HAND -> Icon(painterResource(R.drawable.home_task_hand), null, size)
        TaskRowIcon.SPINNER -> CircularProgressIndicator(size, strokeWidth = 2.dp)
        TaskRowIcon.CLOCK -> Icon(painterResource(R.drawable.home_task_clock), null, size)
        TaskRowIcon.CHECK -> Icon(Icons.Default.CheckCircle, null, size)
        TaskRowIcon.CLOSED -> Icon(Icons.Default.Close, null, size)
        TaskRowIcon.UNKNOWN -> Icon(Icons.Default.Info, null, size)
    }
}

private fun homeStatusText(task: TaskSummary): Int = when (task.column) {
    TaskColumn.YOU -> R.string.needs_you
    TaskColumn.RUNNING -> R.string.running
    TaskColumn.WAITING -> R.string.waiting
    TaskColumn.DONE -> R.string.done
    TaskColumn.CLOSED -> R.string.closed
    TaskColumn.UNKNOWN -> R.string.unknown_status
    null -> statusText(task)
}

@Composable
private fun taskTitle(task: TaskSummary): String = task.title.takeIf { it.isNotBlank() }
    ?: stringResource(R.string.task_number_status, task.id, stringResource(homeStatusText(task)))

private fun statusText(task: TaskSummary): Int = when (task.status) {
        "closed" -> R.string.closed
        "stopping" -> R.string.stopping
        "closing" -> R.string.closing
        else -> when (task.column) {
            TaskColumn.YOU -> R.string.needs_you
            TaskColumn.RUNNING -> R.string.running
            TaskColumn.WAITING -> R.string.waiting
            TaskColumn.DONE -> R.string.done
            TaskColumn.CLOSED -> R.string.closed
            else -> when (task.status) { "running" -> R.string.running; "idle", "stopped" -> R.string.idle; else -> R.string.unknown_status }
        }
    }

@Composable
internal fun StatusLine(task: TaskSummary) {
    val text = statusText(task)
    val icon = when (text) {
        R.string.running -> Icons.Default.PlayArrow
        R.string.closed, R.string.done -> Icons.Default.CheckCircle
        R.string.needs_you -> Icons.Default.Notifications
        else -> Icons.Default.Info
    }
    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(18.dp))
        Text(stringResource(text), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium)
    }
}
