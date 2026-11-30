package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal fun interface ImageResolver {
    suspend fun resolve(scope: HostScope, images: List<StagedImage>): List<String>
    suspend fun confirmed(scope: HostScope, images: List<StagedImage>) {}
}
internal class TaskRepository(
    private val api: HeyaApi, private val sync: EventSynchronizer, private val store: LocalStore,
    private val images: ImageResolver, private val trace: (String) -> Unit = {},
    private val postTimeoutMillis: Long = 30_000
) : Tasks, Cards, java.io.Closeable {
    override val home = sync.home
    override val state = sync.cardView
    private val outbox = MessageOutbox(store)
    private val attempts = CreationAttempts(store)
    private val cache = DetailCache(store)
    private val writes = Mutex()
    private val lock = Any()
    private val pages = linkedMapOf<Pair<HostScope, Long>, MutableStateFlow<TaskPageState>>()
    private val readLocks = mutableMapOf<Pair<HostScope, Long>, Mutex>()
    private val lifecycle = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val changes = Channel<Unit>(Channel.CONFLATED)
    private val dirty = mutableSetOf<Pair<HostScope, Long>>()
    init {
        sync.onTasksChanged = { ids ->
            val current = sync.currentScope()
            synchronized(lock) {
                pages.filterKeys { it.first == current && it.second in ids }.forEach { (key, page) ->
                    page.value = page.value.copy(stale = true); dirty.add(key)
                }
            }
            changes.trySend(Unit)
        }
        sync.onReset = { scope ->
            cache.clear(scope)
            synchronized(lock) { pages.filterKeys { it.first == scope }.values.forEach { it.value = TaskPageState() } }
        }
        lifecycle.launch { for (ignored in changes) {
            val current = sync.currentScope()
            val interested = synchronized(lock) {
                dirty.filter { it.first == current && (pages[it]?.subscriptionCount?.value ?: 0) > 0 }.also { dirty.removeAll(it.toSet()) }
            }
            for ((scope, id) in interested) refresh(scope, id)
        } }
        sync.onReady = { scope -> resumeOutbox(scope) }
    }
    private fun active(s: HostScope) { if (sync.currentScope() != s) fail(FailureKind.NETWORK, "stale-scope") }
    private fun writable(s: HostScope) { active(s); if (!sync.isFresh(s)) fail(FailureKind.NETWORK, "stale-state") }
    fun markStale() { synchronized(lock) { pages.values.forEach { it.value = it.value.copy(stale = true) } } }
    fun clear() { synchronized(lock) { pages.values.forEach { it.value = TaskPageState() }; pages.clear(); readLocks.clear(); dirty.clear() }; outbox.clearViews(); attempts.clearViews() }
    // Local recovery must not depend on a successful detail GET or a live tunnel.
    override fun pendingMessages(scope: HostScope) = outbox.observe(scope).also { view ->
        view.value.forEach { trace("outbox.observe clientId=${it.clientId} stage=${it.stage}") }
    }
    override fun creationAttempts(scope: HostScope) = sync.withScope(scope) { attempts.observe(scope) }
    override suspend fun retryMessages(scope: HostScope): Outcome<Unit> = outcome { writes.withLock { drain(scope, null, retryRejected = true) }; Unit }
    override suspend fun discardMessage(clientId: String): Outcome<Unit> = outcome {
        writes.withLock {
            val scope = sync.currentScope() ?: fail(FailureKind.NETWORK, "stale-scope")
            sync.withScope(scope) {
                val message = outbox.all(scope).firstOrNull { it.clientId == clientId }
                if (message != null) {
                    require(message.stage in setOf("rejected", "unknown"))
                    outbox.confirm(scope, clientId)
                    trace("outbox.removed clientId=$clientId reason=discard")
                }
            }
        }
    }
    override suspend fun refreshHome(): Outcome<Unit> = outcome { sync.refreshHome() }
    override fun observe(scope: HostScope, id: Long): StateFlow<TaskPageState> = synchronized(lock) {
        pages.getOrPut(scope to id) { MutableStateFlow(TaskPageState(cache.read(scope, id))) }.asStateFlow()
    }
    override suspend fun refresh(scope: HostScope, id: Long): Outcome<TaskDetail> = outcome {
        require(id > 0); active(scope)
        val gate = synchronized(lock) { readLocks.getOrPut(scope to id) { Mutex() } }
        gate.withLock {
            val ticket = sync.ticket("task:$id")
            val response = api.raw(scope, "GET", "/api/tasks/$id")
            if (response.status == 404) {
                sync.commitIfCurrent(ticket) { cache.delete(scope, id); publish(scope, id, TaskPageState(failure = response.failure())) }
                throw EngineException(response.failure())
            }
            if (response.status !in 200..299) throw EngineException(response.failure())
            val data = response.objectBody(); val detail = BusinessCodec.detail(data)
            require(detail.task.id == id)
            val published = sync.commitIfCurrent(ticket) {
                cache.save(scope, id, data); publish(scope, id, TaskPageState(detail, false))
            }
            trace("detail.result task=$id published=$published owners=${detail.timeline.count { it.kind == "owner" }}")
            if (published) {
                // Only a detail actually presented to a subscriber marks this exact report as seen.
                if (synchronized(lock) { (pages[scope to id]?.subscriptionCount?.value ?: 0) > 0 }) detail.task.latestReport?.let { markSeen(scope, id, it) }
            } else { synchronized(lock) { dirty.add(scope to id) }; changes.trySend(Unit) }
            detail
        }
    }
    private fun publish(scope: HostScope, id: Long, state: TaskPageState) { synchronized(lock) { pages.getOrPut(scope to id) { MutableStateFlow(TaskPageState()) }.value = state } }
    override suspend fun loadEarlier(scope: HostScope, id: Long, from: Long): Outcome<TaskDetail> = outcome {
        // 当前合同任务详情没有分页参数；重新读取完整的服务器时间线，不虚构 before 端点。
        require(from >= 0); refresh(scope, id).get()
    }
    override suspend fun create(scope: HostScope, draft: NewTaskDraft): Outcome<CreateResult> = outcome {
        writable(scope)
        val attachments = images.resolve(scope, draft.images)
        val body = buildMap<String, Any?> { put("prompt", draft.prompt); if (attachments.isNotEmpty()) put("attachments", attachments) }
        val attempt = randomId()
        sync.withScope(scope) { attempts.start(scope, attempt, body) }
        val response = outcome {
            api.request(scope, "POST", "/api/tasks", body).also {
                if ((it["id"] as? Number)?.toLong()?.let { id -> id > 0 } != true) fail(FailureKind.PROTOCOL, "created-id", Delivery.MAY_HAVE_EXECUTED)
            }
        }
        active(scope)
        when (response) {
            is Outcome.Success -> {
                val id = response.value.long("id")
                sync.withScope(scope) { attempts.finish(scope, attempt, "confirmed", id) }
                images.confirmed(scope, draft.images)
                val detail = refresh(scope, id)
                CreateResult.Created(if (detail is Outcome.Success) detail.value.task else TaskSummary(id, "", "running"))
            }
            is Outcome.Failed -> {
                sync.withScope(scope) { attempts.finish(scope, attempt, if (response.failure.delivery == Delivery.NOT_SENT) "rejected" else "unknown") }
                if (response.failure.delivery != Delivery.NOT_SENT) CreateResult.Uncertain(attempt) else throw EngineException(response.failure)
            }
        }
    }
    override suspend fun send(scope: HostScope, id: Long, draft: MessageDraft): Outcome<MessageReceipt> = outcome {
        trace("send.begin task=$id")
        active(scope); require(id > 0 && (draft.text.isNotBlank() || draft.images.isNotEmpty()))
        writes.withLock {
            // Reconnect must not consume this entry before send can collect its receipt.
            val queued = sync.withScope(scope) { outbox.enqueue(scope, id, draft) }
            trace("enqueue clientId=${queued.clientId} task=$id stage=queued")
            drain(scope, queued.clientId) ?: fail(FailureKind.NETWORK, "queued")
        }
    }.also { if (it is Outcome.Failed) trace("send.failed task=$id kind=${it.failure.kind}") }
    suspend fun resumeOutbox(scope: HostScope) {
        trace("drain.resume")
        try { writes.withLock { drain(scope, null) } }
        catch (e: EngineException) { trace("drain.failed kind=${e.failure.kind}") }
    }
    private suspend fun drain(scope: HostScope, wanted: String?, retryRejected: Boolean = false): MessageReceipt? {
        trace("drain.begin clientId=${wanted ?: "none"} retry=$retryRejected fresh=${sync.isFresh(scope)}")
        writable(scope)
        var receipt: MessageReceipt? = null
        var failure: Failure? = null
        val blocked = mutableSetOf<Long>()
        for (message in outbox.all(scope)) {
            trace("drain.item clientId=${message.clientId} stage=${message.stage}")
            writable(scope)
            if (message.task in blocked) continue
            if (message.stage == "rejected" && !retryRejected) {
                blocked.add(message.task)
                if (wanted == null) failure = failure ?: Failure(FailureKind.CONFLICT, "message-rejected", null, Delivery.NOT_SENT)
                continue
            }
            var body = message.body
            try {
                val result = outcome {
                    try {
                        if (body["attachments"] == null && message.images.isNotEmpty())
                            body = body + ("attachments" to images.resolve(scope, message.images))
                    } catch (e: CancellationException) { throw e }
                    catch (e: EngineException) { throw e }
                    catch (_: Exception) { fail(FailureKind.STORAGE, "image-resolve") }
                    sync.withScope(scope) { outbox.update(scope, message.copy(body = body, stage = "sending")) }
                    trace("message.post clientId=${message.clientId}")
                    val response = try {
                        withTimeout(postTimeoutMillis) { api.request(scope, "POST", "/api/tasks/${message.task}/messages", body) }
                    } catch (_: TimeoutCancellationException) {
                        currentCoroutineContext().ensureActive()
                        fail(FailureKind.TIMEOUT, "message-timeout", Delivery.MAY_HAVE_EXECUTED)
                    }
                    // A 2xx without a usable receipt is not an acknowledgement.
                    if ((response["requestId"] as? String).isNullOrBlank())
                        fail(FailureKind.PROTOCOL, "message-receipt", Delivery.MAY_HAVE_EXECUTED)
                    response
                }
                active(scope)
                when (result) {
                    is Outcome.Success -> {
                        val requestId = result.value.str("requestId")
                        trace("message.ack clientId=${message.clientId} requestId=${requestId.takeIf { Regex("[A-Za-z0-9:_-]{1,100}").matches(it) } ?: "invalid"}")
                        sync.withScope(scope) { outbox.confirm(scope, message.clientId) }
                        trace("outbox.removed clientId=${message.clientId} reason=ack")
                        // Cleanup failure must not replay an already acknowledged message.
                        outcome { images.confirmed(scope, message.images) }
                        if (message.clientId == wanted) receipt = MessageReceipt(message.clientId, requestId)
                    }
                    is Outcome.Failed -> {
                        val missingImage = result.failure.kind == FailureKind.STORAGE && result.failure.code == "image-missing"
                        val rejected = result.failure.delivery == Delivery.NOT_SENT && (missingImage || result.failure.kind !in
                            setOf(FailureKind.STARTING, FailureKind.BUSY, FailureKind.NETWORK, FailureKind.TIMEOUT, FailureKind.STORAGE, FailureKind.RATE_LIMITED))
                        sync.withScope(scope) { outbox.update(scope, message.copy(body = body, stage = if (rejected) "rejected" else "unknown")) }
                        trace("message.failed clientId=${message.clientId} kind=${result.failure.kind} stage=${if (rejected) "rejected" else "unknown"}")
                        blocked.add(message.task)
                        if (wanted == null || wanted == message.clientId) failure = result.failure
                    }
                }
            } catch (e: CancellationException) {
                trace("message.canceled clientId=${message.clientId} stage=unknown")
                throw e
            } finally { outbox.finished(scope, message.clientId) }
        }
        if (receipt == null && failure != null) throw EngineException(failure)
        trace("drain.end clientId=${wanted ?: "none"} acknowledged=${receipt != null}")
        return receipt
    }
    override suspend fun act(scope: HostScope, id: Long, action: TaskAction): Outcome<TaskActionResult> = outcome {
        writable(scope)
        val result = outcome { api.request(scope, "POST", "/api/tasks/$id/${action.wire}", emptyMap<String, String>()) }
        if (result is Outcome.Failed) {
            if (result.failure.delivery == Delivery.MAY_HAVE_EXECUTED) {
                val actual = refresh(scope, id).get().task.status
                val expected = when (action) { TaskAction.STOP -> setOf("stopping", "stopped"); TaskAction.CLOSE -> setOf("closing", "closed"); TaskAction.REOPEN -> setOf("idle", "running") }
                if (actual in expected) return@outcome TaskActionResult()
            }
            throw EngineException(result.failure)
        }
        val data = result.get()
        val note = if (action == TaskAction.REOPEN) (data["note"] as? String)?.takeIf { it.isNotBlank() } else null
        refresh(scope, id).get()
        TaskActionResult(note)
    }
    override suspend fun markSeen(scope: HostScope, id: Long, reportId: String): Outcome<Unit> = outcome {
        writable(scope); api.request(scope, "POST", "/api/tasks/$id/seen", mapOf("report" to reportId)); Unit
    }
    override suspend fun refresh(scope: HostScope): Outcome<Unit> = outcome {
        active(scope); val ticket = sync.ticket("pending"); sync.applyPending(ticket, api.request(scope, "GET", "/api/pending")); Unit
    }
    override suspend fun answer(scope: HostScope, key: CardKey, answer: CardAnswer): Outcome<Unit> = outcome {
        writable(scope)
        if (state.value.stale) fail(FailureKind.NETWORK, "stale-cards")
        val card = sync.cards.value.firstOrNull { it.key == key && !it.answered } ?: fail(FailureKind.CONFLICT, "decided")
        val ticket = sync.ticket("pending")
        require(key.id.matches(Regex("[A-Za-z0-9_-]+")))
        val body = answerBody(card, answer)
        if (!sync.current(ticket)) fail(FailureKind.CONFLICT, "card-changed")
        val path = if (key.target == "approval") "/api/approvals/${key.id}" else "/api/questions/${key.id}"
        val response = api.raw(scope, "POST", path, body)
        active(scope)
        val data = response.objectBody()
        if (response.status in 200..299 || response.status == 409 && data["error"] == "decided") {
            sync.commitIfCurrent(ticket) { sync.decision(scope, key, data.str("status")) }; Unit
        } else throw EngineException(response.failure())
    }
    private suspend fun answerBody(card: PendingCard, answer: CardAnswer): Map<String, Any?> {
        val scope = sync.currentScope() ?: fail(FailureKind.NETWORK)
        val body = linkedMapOf<String, Any?>()
        if (card.key.target == "question") body["index"] = requireNotNull(card.key.questionIndex)
        when (answer) {
            CardAnswer.Approve -> { require(card.content is CardContent.Approval); body["decision"] = "approve" }
            is CardAnswer.Reject -> { require(card.content is CardContent.Approval); body["decision"] = "reject"; answer.reason?.let { body["reason"] = it } }
            is CardAnswer.Select -> {
                val question = card.content as? CardContent.Question ?: fail(FailureKind.INVALID)
                require(answer.indices.isNotEmpty() && answer.indices.all { it in question.options.indices } && (question.multiple || answer.indices.size == 1))
                body["selected"] = answer.indices.sorted()
            }
            is CardAnswer.Text -> { require(card.content is CardContent.Question); body["text"] = answer.text; if (answer.images.isNotEmpty()) body["attachments"] = images.resolve(scope, answer.images) }
            CardAnswer.AcceptPlan -> { require(card.content is CardContent.Plan); body["approve"] = true }
            is CardAnswer.ChangePlan -> { require(card.content is CardContent.Plan); body["approve"] = false; body["text"] = answer.text; if (answer.images.isNotEmpty()) body["attachments"] = images.resolve(scope, answer.images) }
        }
        return body
    }
    override fun close() { lifecycle.cancel(); changes.close() }
}
