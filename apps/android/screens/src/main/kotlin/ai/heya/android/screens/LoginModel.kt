package ai.heya.android.screens

import ai.heya.android.contracts.*
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

data class LoginUi(val attempt: LoginAttempt? = null, val device: DeviceApprovalStart? = null,
    val busy: Boolean = false, val error: Failure? = null)
class LoginModel(private val services: HeyaServices) : ViewModel() {
    private val mutable = MutableStateFlow(LoginUi())
    val state = mutable.asStateFlow()
    private var active: Job? = null
    private var generation = 0
    private fun <T> launch(action: suspend () -> Outcome<T>, apply: (T) -> Unit) {
        if (mutable.value.busy) return
        val current = generation
        mutable.update { it.copy(busy = true, error = null) }
        active = viewModelScope.launch {
            try {
                val result = withContext(Dispatchers.IO) { action() }
                if (generation == current) when (result) {
                    is Outcome.Success -> apply(result.value)
                    is Outcome.Failed -> mutable.update { it.copy(error = result.failure) }
                }
            } finally { if (generation == current) mutable.update { it.copy(busy = false) } }
        }
    }
    fun email(address: String) = launch({ services.accounts.startEmail(address.trim()) }) { mutable.update { s -> s.copy(attempt = it) } }
    fun verify(code: String) { val id = mutable.value.attempt?.id ?: return; launch({ services.accounts.finishEmail(id, code.trim()) }) {} }
    fun oauth(provider: OAuthProvider) = launch({ services.accounts.startOAuth(provider) }) {
        mutable.update { s -> s.copy(attempt = it.attempt) }
        val opened = services.browser.open(it.authorizationUrl)
        if (opened is Outcome.Failed) mutable.update { s -> s.copy(error = opened.failure) }
    }
    fun redirect(uri: String) {
        // A browser can return while startOAuth is finishing; serialize after the in-flight start.
        viewModelScope.launch {
            active?.join()
            launch({ services.accounts.acceptRedirect(uri) }) {}
        }
    }
    fun mac() = launch({ services.accounts.startDeviceApproval() }) { mutable.update { s -> s.copy(attempt = it.attempt, device = it) } }
    fun resetAfterLogin() { generation++; mutable.value = LoginUi() }
    fun cancel() {
        val id = mutable.value.attempt?.id
        generation++; active?.cancel(); mutable.value = LoginUi()
        if (id != null) viewModelScope.launch(Dispatchers.IO) { services.accounts.cancelLogin(id) }
    }
    /** Called only while the page lifecycle is STARTED. No background polling. */
    suspend fun poll() {
        val start = mutable.value.device ?: return
        while (currentCoroutineContext().isActive && mutable.value.device == start) {
            if (System.currentTimeMillis() >= start.attempt.expiresAtMillis) {
                mutable.update { it.copy(error = Failure(FailureKind.INVALID, "login-expired", null, Delivery.NOT_SENT)) }
                return
            }
            delay(start.pollIntervalMillis.coerceAtLeast(1000))
            val result = withContext(Dispatchers.IO) { services.accounts.pollDeviceApproval(start.attempt.id) }
            if (mutable.value.device != start) return
            when (result) {
                is Outcome.Success -> return
                is Outcome.Failed -> when (result.failure.kind) {
                    FailureKind.PENDING -> Unit
                    FailureKind.RATE_LIMITED -> delay((result.failure.retryAfterMillis ?: 5000).coerceAtLeast(1000))
                    else -> { mutable.update { it.copy(error = result.failure) }; return }
                }
            }
        }
    }
}
