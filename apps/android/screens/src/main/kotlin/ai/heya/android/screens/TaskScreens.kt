package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.CancellationException

internal val ImageListSaver = listSaver<List<StagedImage>, Any>(
    save = { list -> list.flatMap { listOf(it.localId, it.mime, it.size) } },
    restore = { list -> list.chunked(3).map { StagedImage(it[0] as String, it[1] as String, it[2] as Long) } }
)

private data class SentEcho(val clientId: String, val text: String, val ownersBefore: Int)

@Composable
internal fun NewTaskScreen(model: HeyaModel, scope: HostScope?) {
    var prompt by rememberSaveable(scope) { mutableStateOf("") }
    var images by rememberSaveable(scope, stateSaver = ImageListSaver) { mutableStateOf(emptyList()) }
    val work by model.operations.collectAsStateWithLifecycle()
    val localUncertain by model.creationUncertain.collectAsStateWithLifecycle()
    val home by model.services.tasks.home.collectAsStateWithLifecycle()
    val historyFlow = remember(scope, home.stale) {
        if (scope != null && !home.stale) model.services.tasks.creationAttempts(scope) else MutableStateFlow(emptyList())
    }
    val history by historyFlow.collectAsStateWithLifecycle()
    var acknowledged by rememberSaveable(scope) { mutableStateOf(emptyList<String>()) }
    val unknown = history.filter { it.stage == "unknown" }.map { it.id }
    val uncertain = localUncertain || unknown.any { it !in acknowledged }
    var confirmNew by remember { mutableStateOf(false) }
    val busy = "create" in work.busy || "new-images" in work.busy
    val session by model.services.connection.state.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        OutlinedTextField(prompt, { prompt = it }, Modifier.fillMaxWidth().testTag("new-prompt"), label = { Text(stringResource(R.string.prompt)) }, minLines = 4, enabled = !busy && !uncertain)
        ImagePicker(model, scope, "new-images", images, { images = it }, !busy && !uncertain)
        HeyaButton(stringResource(R.string.create), {
            // A queued click can retain an enabled callback after the successful submit cleared the draft.
            if (scope != null && !uncertain && (prompt.isNotBlank() || images.isNotEmpty())) {
                model.create(scope, NewTaskDraft(prompt.trim(), images)) { prompt = ""; images = emptyList() }
            }
        }, Modifier.fillMaxWidth(), !uncertain && scope != null && session is SessionState.Ready && (prompt.isNotBlank() || images.isNotEmpty()), busy, true)
        FailureLine(work.failures["create"] ?: work.failures["new-images"])
        if (uncertain) {
            Text(stringResource(R.string.uncertain_create))
            HeyaButton(stringResource(R.string.home), { model.navigate("home"); model.refreshHome() })
            HeyaButton(stringResource(R.string.checked_create), { confirmNew = true })
        }
    }
    if (confirmNew) AlertDialog(onDismissRequest = { confirmNew = false },
        title = { Text(stringResource(R.string.confirm_new)) },
        text = { Text(stringResource(R.string.uncertain_create)) },
        confirmButton = { HeyaButton(stringResource(R.string.confirm), {
            acknowledged = unknown; model.acknowledgeCreation(); prompt = ""; images = emptyList(); confirmNew = false
        }, primary = true) },
        dismissButton = { HeyaButton(stringResource(R.string.cancel), { confirmNew = false }) })
}

@Composable
internal fun TaskScreen(model: HeyaModel, scope: HostScope?, id: Long) {
    if (scope == null) { Loading(); return }
    key(scope, id) { TaskContent(model, scope, id) }
}

@Composable
private fun TaskContent(model: HeyaModel, scope: HostScope, id: Long) {
    val context = LocalContext.current
    fun trace(event: String) {
        if (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
            android.util.Log.d("HeyaSend", "ui.$event task=$id")
    }
    val observable = remember(scope, id) { model.services.tasks.observe(scope, id) }
    val page by observable.collectAsStateWithLifecycle()
    val cards by model.services.cards.state.collectAsStateWithLifecycle()
    val work by model.operations.collectAsStateWithLifecycle()
    val session by model.services.connection.state.collectAsStateWithLifecycle()
    var outbox by remember(scope) { mutableStateOf<kotlinx.coroutines.flow.StateFlow<List<PendingMessage>>>(MutableStateFlow(emptyList())) }
    LaunchedEffect(scope) {
        try { outbox = model.services.tasks.pendingMessages(scope) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { model.fail("outbox/$id", FailureKind.STORAGE); trace("outbox.failed") }
    }
    val pending by outbox.collectAsStateWithLifecycle()
    val taskPending = pending.filter { it.taskId == id }
    val timeline = rememberLazyListState()
    val refreshKey = "task/$id"
    val sendKey = "send/$id"
    val actionKey = "action/$id"
    var actionNote by remember(scope, id) { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<TaskAction?>(null) }
    var discard by remember { mutableStateOf<PendingMessage?>(null) }
    var text by rememberSaveable(id) { mutableStateOf("") }
    var images by rememberSaveable(id, stateSaver = ImageListSaver) { mutableStateOf(emptyList()) }
    var sendingText by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var sentEchoes by remember { mutableStateOf(emptyList<SentEcho>()) }
    val detail = page.detail
    val canMessage = detail?.task?.status in setOf("running", "idle")
    val canReopen = detail?.task?.status in setOf("closed", "stopped")
    fun owners(text: String) = observable.value.detail?.timeline.orEmpty().count { it.kind == "owner" && it.text == text }
    val visibleEchoes = sentEchoes.filter { it.text.isBlank() || owners(it.text) <= it.ownersBefore }
    LaunchedEffect(detail?.timeline) { sentEchoes = sentEchoes.filter { it.text.isBlank() || owners(it.text) <= it.ownersBefore } }
    val ready = session is SessionState.Ready && !page.stale
    val busy = sendKey in work.busy || "images/$id" in work.busy
    fun refresh() {
        val before = sentEchoes.map { it.clientId }.toSet()
        model.run(refreshKey, { model.services.tasks.refresh(scope, id) }) { updated ->
            if (!observable.value.stale && observable.value.detail == updated) {
                sentEchoes = sentEchoes.filterNot { it.clientId in before }
                trace("refreshed")
            }
        }
    }
    fun retry() {
        if (observable.value.detail?.task?.status !in setOf("running", "idle")) return
        val before = outbox.value.filter { it.taskId == id }
        val echoes = before.mapIndexed { index, message ->
            SentEcho(message.clientId, message.text, owners(message.text) + visibleEchoes.count { it.text == message.text } +
                before.take(index).count { it.text == message.text })
        }
        model.run(sendKey, { model.services.tasks.retryMessages(scope) }) {
            // retryMessages succeeds only after the queued entries received acknowledgements.
            sentEchoes = sentEchoes + echoes
        }
    }
    LaunchedEffect(scope, id) { refresh(); model.run("cards", { model.services.cards.refresh(scope) }) }
    LaunchedEffect(taskPending, sendingText) {
        if (sendingText != null && taskPending.any { it.text == sendingText }) {
            text = ""; images = emptyList(); sendingText = null
        }
    }
    LaunchedEffect(taskPending.map { it.clientId }) {
        if (taskPending.isNotEmpty()) {
            val count = snapshotFlow { timeline.layoutInfo.totalItemsCount }.first { it > 0 }
            timeline.scrollToItem(count - 1)
        }
    }
    Column(Modifier.fillMaxSize().imePadding()) {
        LazyColumn(Modifier.weight(1f).testTag("timeline"), state = timeline, contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            item {
                FailureLine(page.failure ?: work.failures[refreshKey], ::refresh)
                if (page.stale) Loading()
            }
            if (detail != null) {
                item {
                    Text(detail.task.title, style = MaterialTheme.typography.headlineSmall)
                    Spacer(Modifier.height(8.dp)); StatusLine(detail.task)
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (detail.task.status == "running") HeyaButton(stringResource(R.string.stop), { confirm = TaskAction.STOP }, enabled = ready, busy = actionKey in work.busy)
                        if (canMessage) HeyaButton(stringResource(R.string.close_task), {
                            confirm = TaskAction.CLOSE
                        }, enabled = ready, busy = actionKey in work.busy)
                    }
                    if (canMessage) FailureLine(work.failures[actionKey])
                    actionNote?.let { Text(it, Modifier.testTag("task-action-note"), style = MaterialTheme.typography.bodyMedium) }
                }
                items(cards.items.filter { it.taskId == id }, key = { "card/${it.key}" }) { CardView(it, cards.stale, model, scope) }
                item { Heading(R.string.timeline) }
                if (detail.hasEarlier) item {
                    HeyaButton(stringResource(R.string.load_earlier), { model.run(refreshKey, { model.services.tasks.loadEarlier(scope, id, detail.timeline.firstOrNull()?.at ?: 0) }) }, busy = refreshKey in work.busy)
                }
                if (detail.timeline.isEmpty()) item { Text(stringResource(R.string.no_items)) }
                items(detail.timeline, key = { "entry/${it.key}" }) { entry ->
                    HeyaCard {
                        Text(stringResource(if (entry.kind == "owner") R.string.you else R.string.assistant), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Markdown(entry.text)
                        entry.attachments.forEach { AttachmentView(model.services.images, scope, it) }
                    }
                }
            }
            items(taskPending, key = { "pending/${it.clientId}" }) { message ->
                val removable = message.stage == "rejected" || message.stage == "unknown"
                HeyaCard(Modifier.testTag("pending-${message.clientId}")) {
                    Text(stringResource(R.string.you), style = MaterialTheme.typography.labelMedium)
                    Text(message.text.ifBlank { stringResource(R.string.pending_photos) })
                    Text(stringResource(when (message.stage) {
                        "rejected" -> R.string.message_failed
                        "unknown" -> R.string.message_unknown
                        "sending" -> R.string.message_sending
                        else -> R.string.queued
                    }), color = if (removable) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                    if (removable) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        HeyaButton(stringResource(R.string.resend), ::retry,
                            Modifier.testTag("resend-${message.clientId}"), enabled = ready && canMessage && !busy && "discard/$id" !in work.busy, busy = sendKey in work.busy)
                        HeyaButton(stringResource(R.string.delete_message), { discard = message },
                            Modifier.testTag("delete-${message.clientId}"), enabled = !busy && "discard/$id" !in work.busy)
                    }
                }
            }
            items(visibleEchoes, key = { "sent/${it.clientId}" }) { message ->
                HeyaCard(Modifier.testTag("sent-${message.clientId}")) {
                    Text(stringResource(R.string.you), style = MaterialTheme.typography.labelMedium)
                    Text(message.text.ifBlank { stringResource(R.string.pending_photos) })
                    Text(stringResource(R.string.message_sent), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            item { HeyaButton(stringResource(R.string.refresh), ::refresh, busy = refreshKey in work.busy) }
        }
        Surface(color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxWidth().padding(12.dp)) {
                if (detail != null && !canMessage) {
                    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(stringResource(R.string.task_closed_message), Modifier.weight(1f))
                        HeyaButton(stringResource(R.string.reopen), {
                            actionNote = null
                            model.run(actionKey, { model.services.tasks.act(scope, id, TaskAction.REOPEN) }) { actionNote = it.note }
                        }, Modifier.testTag("reopen-task"), enabled = ready && canReopen, busy = actionKey in work.busy)
                    }
                    FailureLine(work.failures[actionKey])
                } else {
                    if (taskPending.any { it.stage != "rejected" && it.stage != "unknown" }) {
                        Text(stringResource(R.string.queued))
                        HeyaButton(stringResource(R.string.retry), ::retry, enabled = ready, busy = sendKey in work.busy)
                    }
                    OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth().testTag("message"), label = { Text(stringResource(R.string.message)) }, maxLines = 5, enabled = !busy && canMessage)
                    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { ImagePicker(model, scope, "images/$id", images, { images = it }, !busy && canMessage) }
                        IconButton({
                            trace("send.click")
                            if (observable.value.detail?.task?.status in setOf("running", "idle") && sendKey !in model.operations.value.busy && outbox.value.none { it.taskId == id } &&
                                (text.isNotBlank() || images.isNotEmpty())) {
                                // Capture on the UI thread; the IO action must not read mutable Compose draft state.
                                val draft = MessageDraft(text.trim(), images)
                                val ownersBefore = owners(draft.text) + visibleEchoes.count { it.text == draft.text }
                                sendingText = draft.text
                                trace("send.accepted")
                                model.run(sendKey, { model.services.tasks.send(scope, id, draft) }) { receipt ->
                                    sentEchoes = sentEchoes + SentEcho(receipt.clientId, draft.text, ownersBefore)
                                    text = ""; images = emptyList(); sendingText = null
                                    trace("send.ack")
                                }
                            }
                        }, enabled = ready && !busy && canMessage && taskPending.isEmpty() && (text.isNotBlank() || images.isNotEmpty()),
                            colors = IconButtonDefaults.filledIconButtonColors()) {
                            if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                            else Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.send))
                        }
                    }
                }
                FailureLine(work.failures[sendKey] ?: work.failures["outbox/$id"] ?: work.failures["images/$id"] ?: work.failures["discard/$id"])
            }
        }
    }
    confirm?.let { action ->
        AlertDialog(onDismissRequest = { confirm = null }, title = { Text(stringResource(when (action) { TaskAction.STOP -> R.string.stop_confirm; TaskAction.CLOSE -> R.string.close_confirm; TaskAction.REOPEN -> R.string.reopen })) },
            confirmButton = { HeyaButton(stringResource(R.string.confirm), { confirm = null; model.run(actionKey, { model.services.tasks.act(scope, id, action) }) }, primary = true) },
            dismissButton = { HeyaButton(stringResource(R.string.cancel), { confirm = null }) })
    }
    discard?.let { message ->
        AlertDialog(onDismissRequest = { discard = null },
            title = { Text(stringResource(R.string.delete_message_confirm)) },
            text = { Text(stringResource(R.string.delete_message_detail)) },
            confirmButton = { HeyaButton(stringResource(R.string.delete_message), {
                discard = null
                model.run("discard/$id", { model.services.tasks.discardMessage(message.clientId) }) { model.clearFailure(sendKey) }
            }, Modifier.testTag("confirm-delete-message"), primary = true) },
            dismissButton = { HeyaButton(stringResource(R.string.cancel), { discard = null }) })
    }
}
