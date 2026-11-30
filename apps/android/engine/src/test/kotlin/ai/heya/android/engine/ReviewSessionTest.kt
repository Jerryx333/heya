package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.TunnelFrame
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlin.test.*

class ReviewSessionTest {
    private val one = Host("one", "one", Bytes(ByteArray(32) { 1 }), true)
    private val two = Host("two", "two", Bytes(ByteArray(32) { 2 }), true)
    private class Frames : FrameSession {
        var closed = false
        override suspend fun send(frame: TunnelFrame) {}
        override suspend fun receive(): TunnelFrame = awaitCancellation()
        override fun close() { closed = true }
    }
    private class Account(private val list: List<Host>) : AccountDirectory {
        var revoked = false
        override fun identity() = if (revoked) null else CloudIdentity("account", "d", "alias")
        override suspend fun hosts() = list
        override suspend fun verify() {}
        override fun revoke() { revoked = true }
    }
    @Test fun changedPinSkipsPreferredHostAndAllChangedBlocks() = runBlocking<Unit> {
        withTimeout(3000) {
            val store = MemoryStore(); val pins = HostPins(store); pins.commit("account", one)
            val changed = one.copy(publicKey = Bytes(ByteArray(32) { 3 }))
            for (hosts in listOf(listOf(changed, two), listOf(changed))) {
                val dialed = mutableListOf<String>()
                val controller = SessionController(Account(hosts), pins, { _, h, _ -> dialed.add(h.id); Frames() }, { awaitCancellation() }, {})
                try {
                    controller.foreground()
                    if (hosts.size == 2) {
                        val ready = controller.state.first { it is SessionState.Ready } as SessionState.Ready
                        assertEquals("two", ready.host.id); assertEquals(listOf("two"), dialed)
                    } else {
                        val blocked = controller.state.first { it is SessionState.Blocked } as SessionState.Blocked
                        assertEquals(FailureKind.HOST_KEY_CHANGED, blocked.failure.kind); assertTrue(dialed.isEmpty())
                    }
                } finally { controller.close() }
            }
        }
    }
    @Test fun controllerRevokedSignsOutAccountErrorsLockAndPendingWaits() = runBlocking<Unit> {
        withTimeout(3000) {
            for (code in listOf("revoked", "account-offline", "account-removed", "account-unjoined", "pending")) {
                val account = Account(listOf(one)); val pauses = Channel<Long>(Channel.UNLIMITED)
                val controller = SessionController(account, HostPins(MemoryStore()), { _, _, _ ->
                    throw EngineException(response(403, mapOf("error" to code)).failure())
                }, { awaitCancellation() }, {}, pause = { pauses.send(it); awaitCancellation() })
                try {
                    controller.foreground()
                    if (code == "revoked") {
                        // FindingMac/Connecting may conflate; account revocation is the decisive observable fact.
                        withTimeout(1000) { while (!account.revoked) yield() }
                        controller.state.first { it is SessionState.SignedOut }
                    } else {
                        val blocked = controller.state.first { it is SessionState.Blocked } as SessionState.Blocked
                        assertEquals(if (code == "pending") FailureKind.PENDING else FailureKind.MAC_LOCKED, blocked.failure.kind)
                        assertFalse(account.revoked)
                        if (code == "pending") assertEquals(30_000L, pauses.receive())
                        else assertTrue(pauses.tryReceive().isFailure)
                    }
                } finally { controller.close() }
            }
        }
    }
    @Test fun defaultNetworkIdentityChangeReconnectsWhileStillAvailable() = runBlocking<Unit> {
        withTimeout(3000) {
            val dialed = Channel<Frames>(4)
            val controller = SessionController(Account(listOf(one)), HostPins(MemoryStore()), { _, _, _ -> Frames().also { dialed.send(it) } }, { awaitCancellation() }, {})
            val networks = DefaultNetworkTracker { controller.defaultNetworkChanged() }
            try {
                networks.available("wifi"); controller.foreground()
                val first = dialed.receive(); controller.state.first { it is SessionState.Ready }
                networks.available("wifi"); assertTrue(dialed.tryReceive().isFailure)
                networks.available("cellular")
                val second = dialed.receive(); assertTrue(first.closed); assertFalse(second.closed)
            } finally { controller.close() }
        }
    }
    @Test fun busyMacResponseDoesNotCloseReadyTransport() = runBlocking<Unit> {
        withTimeout(3000) {
            val frames = Frames()
            val controller = SessionController(Account(listOf(one)), HostPins(MemoryStore()), { _, _, _ -> frames }, { awaitCancellation() }, {})
            try {
                controller.foreground(); val ready = controller.state.first { it is SessionState.Ready } as SessionState.Ready
                for (code in listOf("busy", "starting")) controller.macFailure(ready.scope, response(503, mapOf("error" to code)).failure())
                assertFalse(frames.closed); assertIs<SessionState.Ready>(controller.state.value)
            } finally { controller.close() }
        }
    }
    @Test fun relayRevocationAfterReadyStopsSessionAndSignsOut() = runBlocking<Unit> {
        withTimeout(3000) {
            val account = Account(listOf(one)); val revoke = CompletableDeferred<Unit>(); var closed = false
            val frames = object : FrameSession {
                override suspend fun send(frame: TunnelFrame) {}
                override suspend fun receive(): TunnelFrame { revoke.await(); fail(FailureKind.REVOKED, "revoked") }
                override fun close() { closed = true }
            }
            val controller = SessionController(account, HostPins(MemoryStore()), { _, _, _ -> frames }, { awaitCancellation() }, {})
            try {
                controller.foreground(); controller.state.first { it is SessionState.Ready }
                revoke.complete(Unit); controller.state.first { it is SessionState.SignedOut }
                assertTrue(account.revoked); assertTrue(closed)
            } finally { controller.close() }
        }
    }

}
