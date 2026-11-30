package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.delay
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.net.URI
import java.net.URLDecoder

internal class CloudAccounts(
    private val client: CloudClient, private val keys: DeviceKeys, private val store: LocalStore,
    private val clock: () -> Long = System::currentTimeMillis, private val deviceName: String = "Heya Android"
) : Accounts {
    private val lock = Any()
    private val identityKey = ObjectKey("identity")
    private val loginKey = ObjectKey("login")
    private val mutable = MutableStateFlow<LoginState>(LoginState.SignedOut)
    override val login = mutable.asStateFlow()
    @Volatile private var identity: CloudIdentity? = null
    @Volatile private var pending: PendingLogin? = null
    private var generation = 0L
    private var foreground = true
    private var signingOut = false
    private val pollers = mutableSetOf<Job>()
    var onInvalidated: () -> Unit = {}
    init {
        try {
            store.read(identityKey)?.let { data ->
                val value = json(data)
                val found = CloudIdentity(value.str("account"), value.str("device"), value.str("alias"))
                keys.publicX963(found.signingKeyAlias)
                identity = found; mutable.value = LoginState.SignedIn(found)
            }
            if (identity == null) store.read(loginKey)?.let { data ->
                val value = json(data)
                val attempt = LoginAttempt(value.str("id"), CloudNodeId.valueOf(value.str("node")), LoginKind.valueOf(value.str("kind")), value.long("expires"))
                pending = PendingLogin(attempt, value.str("alias"), value.str("flow"), value["deviceCode"] as? String, value.long("interval"))
                keys.publicX963(value.str("alias"))
                if (clock() >= attempt.expiresAtMillis) clearPending() else mutable.value = LoginState.Waiting(attempt)
            }
        } catch (_: Exception) { mutable.value = LoginState.Failed(Failure(FailureKind.STORAGE, "restore", null, Delivery.NOT_SENT)) }
    }
    private data class PendingLogin(val attempt: LoginAttempt, val alias: String, val flow: String, val deviceCode: String?, val interval: Long)
    fun currentIdentity(): CloudIdentity? = identity
    private fun device(alias: String) = mapOf("kind" to "client", "platform" to "android", "name" to deviceName, "key" to b64(keys.publicX963(alias)))
    private fun request(path: String, body: Any? = emptyMap<String, String>()) = HttpRequest("POST", path, listOf("Content-Type" to "application/json"), Bytes(Json.encode(body)))
    private fun checked(response: HttpResponse): Map<String, Any?> {
        if (response.status !in 200..299) throw EngineException(response.failure())
        return response.objectBody()
    }
    private fun clearPending() {
        pending?.let { keys.delete(it.alias) }
        pending = null; store.delete(loginKey)
    }
    private fun save(record: PendingLogin) {
        val a = record.attempt
        store.write(loginKey, Json.encode(mapOf("id" to a.id, "node" to a.node.name, "kind" to a.kind.name, "expires" to a.expiresAtMillis,
            "alias" to record.alias, "flow" to record.flow, "deviceCode" to record.deviceCode, "interval" to record.interval)))
        pending = record; mutable.value = LoginState.Waiting(a)
    }
    private suspend fun start(kind: LoginKind, method: String, path: String, body: (String) -> Any?): Pair<PendingLogin, Map<String, Any?>> {
        val ticket: Long
        val alias: String
        synchronized(lock) {
            if (identity != null || signingOut) fail(FailureKind.INVALID, "already-signed-in")
            if ((mutable.value as? LoginState.Failed)?.failure?.kind == FailureKind.STORAGE) fail(FailureKind.STORAGE, "restore")
            clearPending(); ticket = ++generation; alias = keys.createP256()
        }
        try {
            // Only the start can change nodes. A flow is thereafter pinned to the answering node.
            val (methodNode, methodResponse) = client.failover { HttpRequest("GET", "/v1/auth/methods") }
            var selected = methodNode
            val available = checked(methodResponse)
            val via = (available["via"] as? Map<*, *>)?.get(method) as? String
            val response = if (via != null) {
                selected = CloudNodeId.entries.single { it.wire == via }
                checked(client.pinned(selected, request(path, body(alias))))
            } else {
                val (node, answer) = client.failover { request(path, body(alias)) }
                selected = node; checked(answer)
            }
            val expires = (response["expiresIn"] as? Number)?.toLong()?.times(1000) ?: 600_000L
            val attempt = LoginAttempt(randomId(), selected, kind, clock() + expires)
            val record = PendingLogin(attempt, alias, response["flow"] as? String ?: "", response["deviceCode"] as? String,
                ((response["interval"] as? Number)?.toLong() ?: 3).coerceAtLeast(1) * 1000)
            synchronized(lock) { if (ticket != generation) fail(FailureKind.UNAUTHORIZED, "stale-login"); save(record) }
            return record to response
        } catch (e: Exception) { keys.delete(alias); throw e }
    }
    override suspend fun startEmail(address: String): Outcome<LoginAttempt> = outcome {
        start(LoginKind.EMAIL, "email", "/v1/auth/code/start") { mapOf("kind" to "email", "to" to address) }.first.attempt
    }
    override suspend fun startOAuth(provider: OAuthProvider): Outcome<OAuthStart> = outcome {
        val (record, response) = start(LoginKind.OAUTH, provider.wire, "/v1/auth/oauth/${provider.wire}/start") { emptyMap<String, String>() }
        val url = response.str("url"); require(URI(url).scheme == "https")
        OAuthStart(record.attempt, url)
    }
    override suspend fun startDeviceApproval(): Outcome<DeviceApprovalStart> = outcome {
        val (record, response) = start(LoginKind.DEVICE_APPROVAL, "device", "/v1/auth/device/start") { alias ->
            val message = "heya-cloud-v1 devicecode\n\n${b64(keys.publicX963(alias))}\n".toByteArray()
            mapOf("device" to device(alias), "sig" to b64(keys.signSha256Der(alias, message)))
        }
        DeviceApprovalStart(record.attempt, response.str("userCode"), record.interval)
    }
    private fun requireAttempt(id: String, kind: LoginKind): PendingLogin = synchronized(lock) {
        val record = pending ?: fail(FailureKind.INVALID, "no-login")
        if (record.attempt.id != id || record.attempt.kind != kind) fail(FailureKind.INVALID, "login-mismatch")
        if (clock() >= record.attempt.expiresAtMillis) { clearPending(); mutable.value = LoginState.SignedOut; fail(FailureKind.INVALID, "flow-gone") }
        record
    }
    private suspend fun finish(record: PendingLogin, path: String, value: Pair<String, String>): CloudIdentity {
        val message = "heya-cloud-v1 join\n${record.flow}\n${b64(keys.publicX963(record.alias))}".toByteArray()
        val response = client.pinned(record.attempt.node, request(path, mapOf("flow" to record.flow, value.first to value.second,
            "device" to device(record.alias), "sig" to b64(keys.signSha256Der(record.alias, message)))))
        return commit(record, checked(response))
    }
    private fun commit(record: PendingLogin, data: Map<String, Any?>): CloudIdentity = synchronized(lock) {
        if (pending?.attempt?.id != record.attempt.id) fail(FailureKind.UNAUTHORIZED, "stale-login")
        val found = CloudIdentity(data.str("account"), data.str("device"), record.alias)
        store.write(identityKey, Json.encode(mapOf("account" to found.accountId, "device" to found.deviceId, "alias" to found.signingKeyAlias)))
        store.delete(loginKey); pending = null; identity = found; mutable.value = LoginState.SignedIn(found)
        found
    }
    override suspend fun finishEmail(attemptId: String, code: String): Outcome<CloudIdentity> = outcome {
        finish(requireAttempt(attemptId, LoginKind.EMAIL), "/v1/auth/code/finish", "code" to code)
    }
    override suspend fun acceptRedirect(uri: String): Outcome<CloudIdentity> = outcome {
        val result = try { parseLoginRedirect(uri) } catch (e: EngineException) {
            synchronized(lock) {
                val record = pending ?: fail(FailureKind.INVALID, "no-login")
                requireAttempt(record.attempt.id, LoginKind.OAUTH)
                ++generation; clearPending(); mutable.value = LoginState.Failed(e.failure)
            }
            throw e
        }
        val record = pending ?: fail(FailureKind.INVALID, "no-login")
        finish(requireAttempt(record.attempt.id, LoginKind.OAUTH), "/v1/auth/oauth/finish", "result" to result)
    }
    fun setForeground(value: Boolean) = synchronized(lock) {
        foreground = value
        if (!value) { pollers.toList().forEach { it.cancel() }; pollers.clear() }
    }
    override suspend fun pollDeviceApproval(attemptId: String): Outcome<CloudIdentity> = outcome {
        val job = currentCoroutineContext().job
        synchronized(lock) { if (!foreground) fail(FailureKind.INVALID, "background"); pollers.add(job) }
        try {
        while (true) {
            val record = requireAttempt(attemptId, LoginKind.DEVICE_APPROVAL)
            val response = client.pinned(record.attempt.node, request("/v1/auth/device/poll", mapOf("deviceCode" to record.deviceCode)))
            if (response.status == 428 && response.objectBody()["error"] == "pending") { delay(record.interval); continue }
            return@outcome commit(record, checked(response))
        }
        @Suppress("UNREACHABLE_CODE") error("unreachable")
        } finally { synchronized(lock) { pollers.remove(job) } }
    }
    override suspend fun cancelLogin(attemptId: String) { synchronized(lock) {
        if (pending?.attempt?.id == attemptId) { ++generation; clearPending(); mutable.value = LoginState.SignedOut }
    } }
    suspend fun hosts(): List<Host> {
        val data = signed(HttpRequest("GET", "/v1/hosts")).objectBody()
        return data.list("hosts").map { raw -> val h = raw.obj(); val key = unb64(h.str("hostKey")); require(key.size == 32)
            Host(h.str("id"), h.str("name"), Bytes(key), h["online"] == true) }
    }
    suspend fun verifyAccount() { signed(HttpRequest("GET", "/v1/account")) }
    suspend fun signed(request: HttpRequest): HttpResponse {
        val captured = identity ?: fail(FailureKind.UNAUTHORIZED)
        val response = try { client.signed(captured, request) } catch (e: EngineException) {
            if (e.failure.kind == FailureKind.REVOKED && captured == identity) revokeLocally()
            throw e
        }
        if (captured != identity) fail(FailureKind.UNAUTHORIZED, "stale-identity")
        return response
    }
    override suspend fun devices(): Outcome<List<AccountDevice>> = outcome {
        signed(HttpRequest("GET", "/v1/devices")).objectBody().list("devices").map {
            val d = it.obj(); AccountDevice(d.str("id"), d.str("kind"), d["platform"] as? String, d.str("name"), d["self"] == true, d["online"] as? Boolean)
        }
    }
    override suspend fun removeDevice(id: String): Outcome<Unit> = outcome {
        require(id.matches(Regex("[A-Za-z0-9_-]+")))
        if (id == identity?.deviceId) signOut().get() else signed(HttpRequest("DELETE", "/v1/devices/$id"))
        Unit
    }
    fun revokeLocally() { synchronized(lock) { invalidate(); destroy() } }
    private fun invalidate() { ++generation; pollers.toList().forEach { it.cancel() }; pollers.clear(); onInvalidated() }
    private fun destroy() {
        identity?.let { keys.delete(it.signingKeyAlias) }; clearPending(); store.destroyIdentity()
        identity = null; mutable.value = LoginState.SignedOut
    }
    override suspend fun signOut(): Outcome<SignOutResult> = outcome {
        val old = synchronized(lock) { signingOut = true; invalidate(); identity.also { identity = null; mutable.value = LoginState.SignedOut } }
        var confirmed = false
        try {
            if (old != null) confirmed = outcome { client.signed(old, HttpRequest("DELETE", "/v1/devices/${old.deviceId}")) } is Outcome.Success
        } finally {
            synchronized(lock) { try { old?.let { keys.delete(it.signingKeyAlias) }; destroy() } finally { signingOut = false } }
        }
        SignOutResult(confirmed)
    }
}
internal fun parseLoginRedirect(value: String): String {
    require(value.length <= 4096)
    val uri = URI(value)
    require(uri.scheme == "heya" && uri.host == "login" && uri.rawUserInfo == null && uri.port == -1 && uri.fragment == null && uri.path.isNullOrEmpty())
    val fields = uri.rawQuery.orEmpty().split('&').filter { it.isNotEmpty() }.map {
        val pair = it.split('=', limit = 2); require(pair.size == 2)
        URLDecoder.decode(pair[0], "UTF-8") to URLDecoder.decode(pair[1], "UTF-8")
    }
    require(fields.map { it.first }.distinct().size == fields.size && fields.all { it.first in setOf("r", "error") })
    if (fields.size == 1 && fields[0].first == "error" && fields[0].second in setOf("flow-gone", "provider"))
        fail(FailureKind.INVALID, fields[0].second)
    require(fields.size == 1 && fields[0].first == "r" && fields[0].second.isNotEmpty() && fields[0].second.length <= 2048)
    return fields[0].second
}
