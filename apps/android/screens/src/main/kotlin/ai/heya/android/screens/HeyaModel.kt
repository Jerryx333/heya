package ai.heya.android.screens

import ai.heya.android.contracts.*
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

/** Only contracts cross the screen boundary. The app owns the concrete graph. */
data class HeyaServices(val accounts: Accounts, val connection: Connection, val tasks: Tasks,
    val cards: Cards, val images: Images, val browser: BrowserLauncher)

data class WorkState(val busy: Set<String> = emptySet(), val failures: Map<String, Failure> = emptyMap())
class HeyaModel(val services: HeyaServices) : ViewModel() {
    private val work = MutableStateFlow(WorkState())
    val operations = work.asStateFlow()
    private val deviceList = MutableStateFlow<List<AccountDevice>?>(null)
    val devices = deviceList.asStateFlow()
    private val routeState = MutableStateFlow("home")
    val route = routeState.asStateFlow()
    private val noticeState = MutableStateFlow<Int?>(null)
    val notice = noticeState.asStateFlow()
    private val uncertain = MutableStateFlow(false)
    val creationUncertain = uncertain.asStateFlow()
    fun navigate(route: String) { routeState.value = route }
    fun clearFailure(key: String) { work.update { it.copy(failures = it.failures - key) } }
    fun fail(key: String, kind: FailureKind) { work.update { it.copy(failures = it.failures + (key to Failure(kind, null, null, Delivery.NOT_SENT))) } }
    fun <T> run(key: String, action: suspend () -> Outcome<T>, recordFailure: Boolean = true, success: (T) -> Unit = {}) {
        if (key in work.value.busy) return
        work.update { it.copy(busy = it.busy + key, failures = it.failures - key) }
        viewModelScope.launch {
            try {
                when (val result = withContext(Dispatchers.IO) { action() }) {
                    is Outcome.Success -> success(result.value)
                    is Outcome.Failed -> if (recordFailure) work.update { it.copy(failures = it.failures + (key to result.failure)) }
                }
            } finally { work.update { it.copy(busy = it.busy - key) } }
        }
    }
    // 首页错误属于 home 投影，后台快照也能清除，不能留在操作状态里。
    fun refreshHome() = run("home", { services.tasks.refreshHome() }, recordFailure = false)
    fun devices() = run("devices", { services.accounts.devices() }) { deviceList.value = it }
    fun removeDevice(device: AccountDevice) = run("devices", {
        when (val result = services.accounts.removeDevice(device.id)) {
            is Outcome.Failed -> result
            is Outcome.Success -> services.accounts.devices()
        }
    }) { deviceList.value = it }
    fun signOut() = run("signout", { services.accounts.signOut() }) {
        deviceList.value = null
        routeState.value = "home"
        noticeState.value = if (!it.remoteRevocationConfirmed) R.string.signout_local else null
    }
    fun create(scope: HostScope, draft: NewTaskDraft, completed: () -> Unit) {
        if (uncertain.value) return
        run("create", { services.tasks.create(scope, draft) }) {
            when (it) {
                is CreateResult.Created -> { completed(); navigate("task/${it.task.id}") }
                is CreateResult.Uncertain -> { uncertain.value = true; noticeState.value = R.string.uncertain_create }
            }
        }
    }
    fun acknowledgeCreation() { uncertain.value = false; noticeState.value = null }
}

fun failureText(f: Failure): Int = when {
    f.code == "browser-unavailable" || f.code == "browser-url" -> R.string.browser_error
    f.code == "login-expired" -> R.string.error_expired
    else -> when (f.kind) {
        FailureKind.NETWORK, FailureKind.TIMEOUT -> R.string.error_network
        FailureKind.UNAUTHORIZED, FailureKind.REVOKED -> R.string.error_auth
        FailureKind.INVALID -> R.string.error_invalid
        FailureKind.PENDING -> R.string.error_pending
        FailureKind.BUSY, FailureKind.STARTING, FailureKind.RATE_LIMITED -> R.string.error_busy
        FailureKind.STORAGE -> R.string.error_storage
        FailureKind.HOST_OFFLINE, FailureKind.MAC_LOCKED -> R.string.error_host
        FailureKind.HOST_KEY_CHANGED, FailureKind.CRYPTO_UNAVAILABLE -> R.string.error_security
        FailureKind.CONFLICT -> R.string.error_conflict
        FailureKind.TOO_LARGE -> R.string.error_size
        else -> R.string.error_generic
    }
}
