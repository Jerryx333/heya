package ai.heya.android.contracts

import kotlinx.coroutines.flow.StateFlow

data class Host(val id: String, val name: String, val publicKey: Bytes, val online: Boolean)
data class CloudIdentity(val accountId: String, val deviceId: String, val signingKeyAlias: String)
enum class UiLanguage { SYSTEM, ZH_HANS, EN }
enum class CloudNodeId(val wire: String) { CN("cn"), INTL("intl") }
enum class OAuthProvider(val wire: String) { GITHUB("github"), GOOGLE("google") }
enum class LoginKind { EMAIL, OAUTH, DEVICE_APPROVAL }
data class LoginAttempt(val id: String, val node: CloudNodeId, val kind: LoginKind, val expiresAtMillis: Long)
data class OAuthStart(val attempt: LoginAttempt, val authorizationUrl: String)
data class DeviceApprovalStart(val attempt: LoginAttempt, val userCode: String, val pollIntervalMillis: Long)
data class AccountDevice(val id: String, val kind: String, val platform: String?, val name: String, val self: Boolean, val online: Boolean?)
data class SignOutResult(val remoteRevocationConfirmed: Boolean)
sealed interface LoginState {
    data object SignedOut : LoginState
    data class Waiting(val attempt: LoginAttempt) : LoginState
    data class SignedIn(val identity: CloudIdentity) : LoginState
    data class Failed(val failure: Failure) : LoginState
}
sealed interface SessionState {
    data object SignedOut : SessionState
    data class Authenticating(val attemptId: String) : SessionState
    data class FindingMac(val accountId: String) : SessionState
    data class MacsOffline(val hosts: List<Host>) : SessionState
    data class Connecting(val host: Host) : SessionState
    data class Ready(val scope: HostScope, val host: Host) : SessionState
    data class Reconnecting(val scope: HostScope) : SessionState
    data class Blocked(val failure: Failure) : SessionState
}
interface Accounts {
    val login: StateFlow<LoginState>
    suspend fun startEmail(address: String): Outcome<LoginAttempt>
    suspend fun finishEmail(attemptId: String, code: String): Outcome<CloudIdentity>
    suspend fun startOAuth(provider: OAuthProvider): Outcome<OAuthStart>
    suspend fun acceptRedirect(uri: String): Outcome<CloudIdentity>
    suspend fun startDeviceApproval(): Outcome<DeviceApprovalStart>
    suspend fun pollDeviceApproval(attemptId: String): Outcome<CloudIdentity>
    suspend fun cancelLogin(attemptId: String)
    suspend fun devices(): Outcome<List<AccountDevice>>
    suspend fun removeDevice(id: String): Outcome<Unit>
    suspend fun signOut(): Outcome<SignOutResult>
}
interface Connection {
    val state: StateFlow<SessionState>
    fun foreground()
    fun background()
    fun networkChanged(available: Boolean)
    fun retryNow()
    fun selectHost(id: String)
}
interface BrowserLauncher { fun open(authorizationUrl: String): Outcome<Unit> }
