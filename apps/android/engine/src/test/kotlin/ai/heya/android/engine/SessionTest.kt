package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.TunnelFrame
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlin.test.*

class SessionTest {
    private class SessionFrames : FrameSession {
        var closed = false
        override suspend fun send(frame: TunnelFrame) {}
        override suspend fun receive(): TunnelFrame = awaitCancellation()
        override fun close() { closed = true }
    }
    @Test fun revocationDomainsDoNotConfuseMacLockWithAccountRemoval() {
        val revoked = Failure(FailureKind.REVOKED, "revoked", null, Delivery.NOT_SENT)
        assertEquals(RevocationAction.SIGN_OUT, revocationAction(revoked, true))
        assertEquals(RevocationAction.CHECK_ACCOUNT, revocationAction(revoked, false))
        assertEquals(RevocationAction.LOCK_MAC, revocationAction(response(403, mapOf("error" to "account-offline")).failure(), false))
        assertEquals(RevocationAction.RETRY, revocationAction(response(401, mapOf("error" to "unauthorized")).failure(), true))
    }
    @Test fun oneMacRevokedChecksAccountThenSelectsOtherAndBackgroundCloses() = runBlocking {
        withTimeout(3000) {
            var checks = 0; var revoked = false
            val hosts = listOf(Host("one", "one", Bytes(ByteArray(32) { 1 }), true), Host("two", "two", Bytes(ByteArray(32) { 2 }), true))
            val account = object : AccountDirectory {
                override fun identity() = CloudIdentity("account", "d", "alias")
                override suspend fun hosts() = hosts
                override suspend fun verify() { checks++ }
                override fun revoke() { revoked = true }
            }
            val sessions = mutableListOf<SessionFrames>(); val errors = Channel<Failure>(2)
            val controller = SessionController(account, HostPins(MemoryStore()), { _, _, _ -> SessionFrames().also { sessions.add(it) } },
                { throw EngineException(errors.receive()) }, {}, pause = { awaitCancellation() }, jitter = { it })
            try {
                controller.foreground()
                val first = controller.state.first { it is SessionState.Ready } as SessionState.Ready
                assertEquals("one", first.host.id)
                errors.send(Failure(FailureKind.REVOKED, "revoked", null, Delivery.NOT_SENT))
                val second = controller.state.first { it is SessionState.Ready && it.host.id == "two" } as SessionState.Ready
                assertEquals(1, checks); assertFalse(revoked); assertEquals("two", second.host.id)
                controller.background(); assertTrue(sessions.all { it.closed })
            } finally { controller.close() }
        }
    }
    @Test fun restoringNetworkWakesSingleBackoffLoopAndOldDialCannotWin() = runBlocking {
        withTimeout(3000) {
            val backoff = Channel<Long>(2); val sessions = mutableListOf<SessionFrames>(); var attempts = 0
            val host = Host("h", "Mac", Bytes(ByteArray(32)), true)
            val account = object : AccountDirectory {
                override fun identity() = CloudIdentity("account", "d", "alias")
                override suspend fun hosts() = listOf(host)
                override suspend fun verify() {}
                override fun revoke() { error("Must not revoke") }
            }
            val controller = SessionController(account, HostPins(MemoryStore()), { _, _, _ ->
                attempts++; if (attempts == 1) fail(FailureKind.NETWORK)
                SessionFrames().also { sessions.add(it) }
            }, { awaitCancellation() }, {}, pause = { backoff.send(it); awaitCancellation() }, jitter = { it })
            try {
                controller.foreground(); assertEquals(1000L, backoff.receive())
                controller.networkChanged(false); controller.networkChanged(true)
                controller.state.first { it is SessionState.Ready }; assertEquals(2, attempts)
                controller.background(); assertTrue(sessions.single().closed)
            } finally { controller.close() }
        }
    }
}
