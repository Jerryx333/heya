package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.random.Random

internal interface AccountDirectory {
    fun identity(): CloudIdentity?
    suspend fun hosts(): List<Host>
    suspend fun verify()
    fun revoke()
}
internal enum class RevocationAction { SIGN_OUT, CHECK_ACCOUNT, LOCK_MAC, RETRY }
internal fun revocationAction(failure: Failure, cloud: Boolean): RevocationAction = when {
    failure.kind == FailureKind.MAC_LOCKED -> RevocationAction.LOCK_MAC
    failure.kind == FailureKind.REVOKED -> if (cloud) RevocationAction.SIGN_OUT else RevocationAction.CHECK_ACCOUNT
    else -> RevocationAction.RETRY
}
internal class HostPins(private val store: LocalStore) {
    private fun key(account: String, id: String) = ObjectKey("pin", account, id)
    fun pinned(account: String, id: String): Boolean = store.read(key(account, id)) != null
    fun check(account: String, host: Host) {
        store.read(key(account, host.id))?.let { if (json(it).str("key") != b64(host.publicKey.copy())) fail(FailureKind.HOST_KEY_CHANGED) }
    }
    fun commit(account: String, host: Host) {
        check(account, host)
        if (!pinned(account, host.id)) store.write(key(account, host.id), Json.encode(mapOf("key" to b64(host.publicKey.copy()), "name" to host.name, "firstAt" to System.currentTimeMillis())))
        store.write(ObjectKey("last-host", account), Json.encode(mapOf("id" to host.id)))
    }
    fun choose(account: String, hosts: List<Host>, excluded: Set<String>, selected: String?): Host? {
        val last = selected ?: store.read(ObjectKey("last-host", account))?.let { json(it).str("id") }
        val candidates = hosts.filter { it.online && it.id !in excluded }
        val matching = candidates.filter { host ->
            try { check(account, host); true }
            catch (e: EngineException) { if (e.failure.kind != FailureKind.HOST_KEY_CHANGED) throw e; false }
        }
        if (candidates.isNotEmpty() && matching.isEmpty()) fail(FailureKind.HOST_KEY_CHANGED)
        return matching.sortedBy { when { it.id == last -> 0; pinned(account, it.id) -> 1; else -> 2 } }.firstOrNull()
    }
}
internal class SessionController(
    private val accounts: AccountDirectory, private val pins: HostPins,
    private val dial: suspend (CloudIdentity, Host, Boolean) -> FrameSession,
    private val synchronize: suspend (HostScope) -> Unit,
    private val stale: () -> Unit,
    private val pause: suspend (Long) -> Unit = { delay(it) },
    private val jitter: (Long) -> Long = { (it * Random.nextDouble(0.8, 1.2)).toLong() }
) : Connection, java.io.Closeable {
    private val owner = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private val mutable = MutableStateFlow<SessionState>(SessionState.SignedOut)
    override val state = mutable.asStateFlow()
    private var job: Job? = null
    private var epoch = 0L
    private var foreground = false
    private var network = true
    private var transport: HostTransport? = null
    private var scope: HostScope? = null
    private var selected: String? = null
    private val excluded = mutableSetOf<String>()
    private var fatal: Failure? = null
    private var apiFailure: Failure? = null
    private var worked = false
    override fun foreground() = synchronized(lock) { foreground = true; restart() }
    override fun background() = synchronized(lock) { foreground = false; stop() }
    override fun networkChanged(available: Boolean) = synchronized(lock) { if (network != available) { network = available; restart() } }
    fun defaultNetworkChanged() = synchronized(lock) { if (network) restart() }
    override fun retryNow() = synchronized(lock) { fatal = null; restart() }
    override fun selectHost(id: String) = synchronized(lock) { selected = id; excluded.remove(id); fatal = null; worked = false; restart() }
    fun invalidate() = synchronized(lock) { stop(); selected = null; excluded.clear(); fatal = null; worked = false; mutable.value = SessionState.SignedOut }
    fun transport(scope: HostScope): HostTransport = synchronized(lock) {
        if (this.scope != scope) fail(FailureKind.NETWORK, "stale-scope")
        transport ?: fail(FailureKind.NETWORK)
    }
    fun macFailure(scope: HostScope, failure: Failure) = synchronized(lock) {
        if (this.scope != scope || failure.kind !in setOf(FailureKind.REVOKED, FailureKind.MAC_LOCKED, FailureKind.PENDING)) return@synchronized
        apiFailure = failure; transport?.close()
    }
    private fun stop() {
        ++epoch; job?.cancel(); job = null
        transport?.close(); transport = null; scope = null; stale()
    }
    private fun restart() {
        stop()
        if (!foreground || !network || fatal != null) return
        val ticket = epoch
        job = owner.launch { run(ticket) }
    }
    private suspend fun run(ticket: Long) {
        var retry = 0
        while (currentCoroutineContext().isActive) {
            val identity = accounts.identity() ?: run { mutable.value = SessionState.SignedOut; return }
            var host: Host? = null
            var relayStage = true
            var owned: HostTransport? = null
            try {
                mutable.value = SessionState.FindingMac(identity.accountId)
                val hosts = accounts.hosts()
                currentCoroutineContext().ensureActive()
                host = synchronized(lock) { pins.choose(identity.accountId, hosts, excluded.toSet(), selected) }
                if (host == null) {
                    mutable.value = if (hosts.any { it.online }) SessionState.Blocked(Failure(FailureKind.REVOKED, "mac-revoked", null, Delivery.NOT_SENT)) else SessionState.MacsOffline(hosts)
                    pause(backoff(retry++)); continue
                }
                pins.check(identity.accountId, host)
                mutable.value = SessionState.Connecting(host)
                val frames = dial(identity, host, worked)
                try {
                    currentCoroutineContext().ensureActive()
                    synchronized(lock) {
                        if (ticket != epoch) fail(FailureKind.NETWORK, "stale-dial")
                        pins.commit(identity.accountId, host)
                        val newScope = HostScope(identity.accountId, host.id, ticket)
                        scope = newScope
                        owned = MultiplexTransport(newScope, frames) { failure ->
                            if (failure.kind == FailureKind.REVOKED) {
                                val revoke = synchronized(lock) {
                                    if (ticket != epoch) false else { stop(); true }
                                }
                                // CloudAccounts can call invalidate while holding its own lock.
                                // Never enter it while holding the session lock.
                                if (revoke) { accounts.revoke(); mutable.value = SessionState.SignedOut }
                            }
                        }
                        transport = owned
                        mutable.value = SessionState.Ready(newScope, host)
                    }
                } catch (e: Exception) { frames.close(); throw e }
                worked = true; retry = 0; relayStage = false
                synchronize(HostScope(identity.accountId, host.id, ticket))
                fail(FailureKind.NETWORK, "events-ended")
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                owned?.close()
                synchronized(lock) { if (ticket == epoch) { transport = null; scope = null; stale() } }
                val failure = synchronized(lock) { apiFailure.also { apiFailure = null } }
                    ?: (e as? EngineException)?.failure ?: Failure(FailureKind.NETWORK, null, null, Delivery.MAY_HAVE_EXECUTED)
                when (revocationAction(failure, relayStage)) {
                    RevocationAction.SIGN_OUT -> { accounts.revoke(); mutable.value = SessionState.SignedOut; return }
                    RevocationAction.CHECK_ACCOUNT -> {
                        val check = outcome { accounts.verify() }
                        if (check is Outcome.Success) { synchronized(lock) { host?.let { excluded.add(it.id) } }; continue }
                        if (check is Outcome.Failed && check.failure.kind == FailureKind.REVOKED) { accounts.revoke(); mutable.value = SessionState.SignedOut; return }
                    }
                    RevocationAction.LOCK_MAC -> { synchronized(lock) { fatal = failure }; mutable.value = SessionState.Blocked(failure); return }
                    RevocationAction.RETRY -> Unit
                }
                if (failure.kind == FailureKind.PENDING) {
                    mutable.value = SessionState.Blocked(failure)
                    pause(30_000)
                    continue
                }
                if (failure.kind in setOf(FailureKind.HOST_KEY_CHANGED, FailureKind.STORAGE, FailureKind.CRYPTO_UNAVAILABLE)) {
                    synchronized(lock) { fatal = failure }; mutable.value = SessionState.Blocked(failure); return
                }
                mutable.value = host?.let { SessionState.Reconnecting(HostScope(identity.accountId, it.id, ticket)) } ?: SessionState.Blocked(failure)
                pause(failure.retryAfterMillis ?: if (failure.kind == FailureKind.STARTING) 1000 else backoff(retry++))
            } finally {
                owned?.close()
                synchronized(lock) { if (ticket == epoch) { transport = null; scope = null; stale() } }
            }
        }
    }
    private fun backoff(attempt: Int) = jitter(listOf(1000L, 2000, 4000, 8000, 16000, 30000)[attempt.coerceAtMost(5)])
    override fun close() { synchronized(lock) { stop(); owner.cancel() } }
}
