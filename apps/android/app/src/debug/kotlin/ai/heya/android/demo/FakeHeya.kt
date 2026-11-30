package ai.heya.android.demo

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import ai.heya.android.contracts.*
import ai.heya.android.screens.HeyaServices
import ai.heya.android.screens.R
import kotlinx.coroutines.flow.*
import java.io.ByteArrayOutputStream

/** Offline graph shared by the debug app and screens/androidTest. Never compiled into release. */
class FakeHeya(private val context: Context, mode: String = "home") : Accounts, Tasks, Images, BrowserLauncher {
    val scope = HostScope("demo", "demo-mac", 1)
    private val identity = CloudIdentity("demo", "demo-phone", "demo-only")
    private val host = Host("demo-mac", word(R.string.demo_mac), Bytes(ByteArray(65)), true)
    override val login = MutableStateFlow<LoginState>(if (mode == "login") LoginState.SignedOut else LoginState.SignedIn(identity))
    private val session = MutableStateFlow<SessionState>(when (mode) {
        "disconnected" -> SessionState.MacsOffline(listOf(host.copy(online = false)))
        "offline" -> SessionState.Blocked(failure(FailureKind.NETWORK))
        "connecting" -> SessionState.Connecting(host)
        "pending" -> SessionState.Blocked(failure(FailureKind.PENDING))
        else -> SessionState.Ready(scope, host)
    })
    val connection = object : Connection {
        override val state = session.asStateFlow()
        override fun foreground() {}
        override fun background() {}
        override fun networkChanged(available: Boolean) { session.value = if (available) SessionState.Ready(scope, host) else SessionState.Blocked(failure(FailureKind.NETWORK)) }
        override fun retryNow() { if (mode != "pending") session.value = SessionState.Ready(scope, host) }
        override fun selectHost(id: String) {}
    }
    private val rows = mutableListOf(
        TaskSummary(1, word(R.string.demo_task_approval), "idle", TaskColumn.YOU),
        TaskSummary(2, word(R.string.demo_task_question), "idle", TaskColumn.YOU),
        TaskSummary(3, word(R.string.demo_task_multiple), "idle", TaskColumn.YOU),
        TaskSummary(4, word(R.string.demo_task_plan), "idle", TaskColumn.YOU),
        TaskSummary(5, word(R.string.demo_task_running), "running", TaskColumn.RUNNING, step = TaskStep(word(R.string.demo_step), 0)),
        TaskSummary(6, word(R.string.demo_task_done), "idle", TaskColumn.DONE, unseen = true, latestReport = "demo-report"),
        TaskSummary(7, word(R.string.demo_task_waiting), "idle", TaskColumn.WAITING),
        TaskSummary(8, word(R.string.demo_task_closed), "closed", TaskColumn.CLOSED)
    )
    private val cardFlow = MutableStateFlow(CardState(listOf(
        PendingCard(CardKey("approval", "approval"), 1, 1, null, false, CardContent.Approval(word(R.string.demo_approval), word(R.string.demo_approval_detail))),
        PendingCard(CardKey("question", "question", 0), 2, 2, null, false, CardContent.Question(word(R.string.demo_question), listOf(word(R.string.demo_today), word(R.string.demo_tomorrow)), false)),
        PendingCard(CardKey("question", "multiple", 0), 3, 3, null, false, CardContent.Question(word(R.string.demo_multiple), listOf(word(R.string.demo_summary), word(R.string.demo_examples)), true)),
        PendingCard(CardKey("question", "plan", 0), 4, 4, null, false, CardContent.Plan(word(R.string.demo_plan)))
    ), stale = mode == "loading"))
    var lastAnswer: Pair<CardKey, CardAnswer>? = null
        private set
    val cards = object : Cards {
        override val state = cardFlow.asStateFlow()
        override suspend fun refresh(scope: HostScope): Outcome<Unit> = Outcome.Success(Unit)
        override suspend fun answer(scope: HostScope, key: CardKey, answer: CardAnswer): Outcome<Unit> {
            lastAnswer = key to answer
            decideElsewhere(key, when (answer) { CardAnswer.Approve, CardAnswer.AcceptPlan -> "approved"; is CardAnswer.Reject -> "rejected"; else -> "answered" })
            return Outcome.Success(Unit)
        }
    }
    override val home = MutableStateFlow(HomeProjection.project(rows, cardFlow.value.items, mode == "loading"))
    private val pages = mutableMapOf<Long, MutableStateFlow<TaskPageState>>()
    private val outbox = MutableStateFlow(if (mode == "failed-message") listOf(
        PendingMessage("demo-failed", 6, word(R.string.demo_failed_message), "rejected")
    ) else if (mode == "unknown-message") listOf(
        PendingMessage("demo-unknown", 6, word(R.string.demo_failed_message), "unknown")
    ) else emptyList())
    var retriedClientIds: List<String> = emptyList()
        private set
    var discardedClientId: String? = null
        private set
    private var deviceRows = listOf(
        AccountDevice("demo-phone", "device", "android", word(R.string.demo_phone), true, true),
        AccountDevice("demo-mac", "host", "mac", word(R.string.demo_mac), false, true)
    )
    private val drafts = mutableMapOf<String, Bytes>()
    private var nextImage = 0
    private var failRefresh = mode == "error"
    val services = HeyaServices(this, connection, this, cards, this, this)
    init { if (mode == "empty") { rows.clear(); cardFlow.value = CardState(emptyList(), false); project() } }
    private fun word(id: Int) = context.getString(id)
    private fun failure(kind: FailureKind) = Failure(kind, null, null, Delivery.NOT_SENT)
    private fun project() { home.value = HomeProjection.project(rows, cardFlow.value.items) }
    fun decideElsewhere(key: CardKey, status: String = "answered") {
        cardFlow.value = cardFlow.value.copy(items = cardFlow.value.items.map { if (it.key == key) it.copy(answered = true, status = status) else it })
        project()
    }
    private fun attempt(kind: LoginKind) = LoginAttempt("demo-attempt", CloudNodeId.INTL, kind, System.currentTimeMillis() + 600_000)
    override suspend fun startEmail(address: String): Outcome<LoginAttempt> = Outcome.Success(attempt(LoginKind.EMAIL)).also { login.value = LoginState.Waiting(it.value) }
    override suspend fun finishEmail(attemptId: String, code: String): Outcome<CloudIdentity> =
        if (code == "123456") signedIn() else Outcome.Failed(failure(FailureKind.INVALID))
    private fun signedIn(): Outcome<CloudIdentity> { login.value = LoginState.SignedIn(identity); return Outcome.Success(identity) }
    override suspend fun startOAuth(provider: OAuthProvider) = Outcome.Success(OAuthStart(attempt(LoginKind.OAUTH), "https://example.invalid/demo"))
    override suspend fun acceptRedirect(uri: String) = signedIn()
    override suspend fun startDeviceApproval() = Outcome.Success(DeviceApprovalStart(attempt(LoginKind.DEVICE_APPROVAL), "12345678", 1000))
    override suspend fun pollDeviceApproval(attemptId: String): Outcome<CloudIdentity> = Outcome.Failed(failure(FailureKind.PENDING))
    override suspend fun cancelLogin(attemptId: String) { login.value = LoginState.SignedOut }
    override suspend fun devices() = Outcome.Success(deviceRows)
    override suspend fun removeDevice(id: String): Outcome<Unit> { deviceRows = deviceRows.filterNot { it.id == id }; return Outcome.Success(Unit) }
    override suspend fun signOut(): Outcome<SignOutResult> { login.value = LoginState.SignedOut; return Outcome.Success(SignOutResult(true)) }
    override fun open(authorizationUrl: String): Outcome<Unit> = Outcome.Success(Unit)
    override suspend fun refreshHome(): Outcome<Unit> {
        val error = if (failRefresh) failure(FailureKind.NETWORK) else null
        home.value = home.value.copy(failure = error)
        return if (error != null) Outcome.Failed(error) else Outcome.Success(Unit)
    }
    override fun observe(scope: HostScope, id: Long): StateFlow<TaskPageState> = pages.getOrPut(id) { MutableStateFlow(TaskPageState(detail(id), false)) }
    private fun detail(id: Long) = TaskDetail(rows.first { it.id == id }, listOf(
        TimelineEntry("owner/$id", "owner", null, word(R.string.demo_prompt), null, emptyList()),
        TimelineEntry("reply/$id", "reply", null, word(R.string.demo_markdown), null, if (id == 1L) listOf(Attachment("demo-image", "image/png", 1024)) else emptyList())
    ), false)
    override suspend fun refresh(scope: HostScope, id: Long): Outcome<TaskDetail> {
        val d = pages[id]?.value?.detail?.copy(task = rows.first { it.id == id }) ?: detail(id)
        pages.getOrPut(id) { MutableStateFlow(TaskPageState()) }.value = TaskPageState(d, false)
        return Outcome.Success(d)
    }
    override suspend fun loadEarlier(scope: HostScope, id: Long, from: Long) = refresh(scope, id)
    override suspend fun create(scope: HostScope, draft: NewTaskDraft): Outcome<CreateResult> {
        val row = TaskSummary((rows.maxOfOrNull { it.id } ?: 0) + 1, draft.prompt, "running", TaskColumn.RUNNING)
        rows += row; project(); return Outcome.Success(CreateResult.Created(row))
    }
    override suspend fun send(scope: HostScope, id: Long, draft: MessageDraft): Outcome<MessageReceipt> {
        val page = pages.getOrPut(id) { MutableStateFlow(TaskPageState(detail(id), false)) }
        page.value = page.value.copy(detail = page.value.detail!!.let { it.copy(timeline = it.timeline + TimelineEntry("sent/${System.nanoTime()}", "owner", null, draft.text, null, emptyList())) })
        return Outcome.Success(MessageReceipt("demo-message", "demo-request"))
    }
    override fun pendingMessages(scope: HostScope): StateFlow<List<PendingMessage>> = outbox.asStateFlow()
    override suspend fun retryMessages(scope: HostScope): Outcome<Unit> {
        retriedClientIds = outbox.value.map { it.clientId }
        outbox.value.forEach { message ->
            val page = pages.getOrPut(message.taskId) { MutableStateFlow(TaskPageState(detail(message.taskId), false)) }
            page.value = page.value.copy(detail = page.value.detail!!.let {
                it.copy(timeline = it.timeline + TimelineEntry("sent/${message.clientId}", "owner", null, message.text, null, emptyList()))
            })
        }
        outbox.value = emptyList()
        return Outcome.Success(Unit)
    }
    override suspend fun discardMessage(clientId: String): Outcome<Unit> {
        val message = outbox.value.firstOrNull { it.clientId == clientId }
        if (message != null && message.stage !in setOf("rejected", "unknown")) return Outcome.Failed(failure(FailureKind.CONFLICT))
        discardedClientId = clientId
        outbox.update { list -> list.filterNot { it.clientId == clientId } }
        return Outcome.Success(Unit)
    }
    override fun creationAttempts(scope: HostScope): StateFlow<List<TaskCreationAttempt>> = MutableStateFlow(emptyList())
    override suspend fun act(scope: HostScope, id: Long, action: TaskAction): Outcome<TaskActionResult> {
        val index = rows.indexOfFirst { it.id == id }
        rows[index] = rows[index].copy(status = if (action == TaskAction.CLOSE) "closed" else "idle", column = if (action == TaskAction.CLOSE) TaskColumn.CLOSED else TaskColumn.DONE)
        refresh(scope, id); project(); return Outcome.Success(TaskActionResult())
    }
    override suspend fun markSeen(scope: HostScope, id: Long, reportId: String) = Outcome.Success(Unit)
    override suspend fun stage(scope: HostScope, encoded: Bytes): Outcome<StagedImage> {
        val id = "demo-${++nextImage}"; drafts[id] = encoded
        return Outcome.Success(StagedImage(id, "image/jpeg", encoded.copy().size.toLong()))
    }
    override suspend fun discard(scope: HostScope, image: StagedImage): Outcome<Unit> { drafts.remove(image.localId); return Outcome.Success(Unit) }
    override suspend fun load(scope: HostScope, attachment: Attachment): Outcome<Bytes> {
        val bitmap = Bitmap.createBitmap(640, 360, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.rgb(243, 236, 227))
        val canvas = android.graphics.Canvas(bitmap)
        val paint = android.graphics.Paint().apply { color = Color.rgb(107, 94, 83) }
        for (i in 0..3) canvas.drawRoundRect(48f, 48f + i * 70, 350f + i * 45, 72f + i * 70, 6f, 6f, paint)
        val output = ByteArrayOutputStream(); bitmap.compress(Bitmap.CompressFormat.PNG, 100, output); bitmap.recycle()
        return Outcome.Success(Bytes(output.toByteArray()))
    }
}
