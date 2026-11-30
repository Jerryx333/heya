package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import ai.heya.android.protocol.TunnelFrame
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*

class Review98SessionTest {
    private val host = Host("host", "Mac", Bytes(ByteArray(32)), true)
    private class Frames : FrameSession {
        val failure = CompletableDeferred<Unit>()
        override suspend fun send(frame: TunnelFrame) {}
        override suspend fun receive(): TunnelFrame { failure.await(); fail(FailureKind.REVOKED, "revoked") }
        override fun close() {}
    }

    @Test fun simultaneousCloudAndTunnelRevocationDoesNotInvertLocks() = runBlocking<Unit> {
        withTimeout(5000) {
            val keys = FakeKeys(); val store = MemoryStore(); val alias = keys.createP256()
            store.write(ObjectKey("identity"), Json.encode(mapOf("account" to "account", "device" to "device", "alias" to alias)))
            val cloud = CloudAccounts(CloudClient(testNodeOrder(), CloudHttp { _, _ ->
                response(403, mapOf("error" to "revoked"))
            }, RequestSigner(keys)), keys, store)
            val cloudHoldingLock = CountDownLatch(1); val tunnelRevoking = CountDownLatch(1)
            val cloudInvalidated = CountDownLatch(1); val tunnelFinished = CountDownLatch(1)
            val completedWithoutSessionLock = AtomicBoolean(false)
            val cloudResult = CompletableDeferred<Outcome<List<AccountDevice>>>()
            val frames = Frames()
            val account = object : AccountDirectory {
                override fun identity() = cloud.currentIdentity()
                override suspend fun hosts() = listOf(host)
                override suspend fun verify() = cloud.verifyAccount()
                override fun revoke() {
                    tunnelRevoking.countDown()
                    // Bounded interleaving: the old implementation fails without leaving deadlocked workers.
                    val unlocked = cloudInvalidated.await(1, TimeUnit.SECONDS)
                    completedWithoutSessionLock.set(unlocked)
                    if (unlocked) cloud.revokeLocally()
                    tunnelFinished.countDown()
                }
            }
            val controller = SessionController(account, HostPins(store), { _, _, _ -> frames }, { awaitCancellation() }, {})
            cloud.onInvalidated = {
                cloudHoldingLock.countDown()
                check(tunnelRevoking.await(2, TimeUnit.SECONDS))
                controller.invalidate()
                cloudInvalidated.countDown()
            }
            val cloudThread = Thread {
                try { cloudResult.complete(runBlocking { cloud.devices() }) }
                catch (e: Throwable) { cloudResult.completeExceptionally(e) }
            }.apply { isDaemon = true }
            try {
                controller.foreground(); controller.state.first { it is SessionState.Ready }
                cloudThread.start(); assertTrue(cloudHoldingLock.await(2, TimeUnit.SECONDS))
                frames.failure.complete(Unit)
                assertTrue(tunnelFinished.await(3, TimeUnit.SECONDS))
                assertEquals(FailureKind.REVOKED, assertIs<Outcome.Failed>(cloudResult.await()).failure.kind)
                assertTrue(completedWithoutSessionLock.get(), "Cloud invalidation must acquire the session lock while tunnel revoke is in progress")
                assertIs<SessionState.SignedOut>(controller.state.value)
                assertIs<LoginState.SignedOut>(cloud.login.value); assertTrue(keys.pairs.isEmpty())
            } finally { tunnelRevoking.countDown(); controller.close(); cloudThread.join(1000) }
        }
    }

    private class Wait(val millis: Long) {
        val release = CompletableDeferred<Unit>()
        val finished = CompletableDeferred<Unit>()
    }

    @Test fun pendingRetriesEveryThirtySecondsAndOnForegroundAndNetworkRecovery() = runBlocking<Unit> {
        withTimeout(5000) {
            // PENDING can originate at the relay handshake or at the Mac API synchronization.
            for (relayPending in listOf(true, false)) {
                val approved = AtomicBoolean(false); val dials = AtomicInteger()
                val waits = Channel<Wait>(Channel.UNLIMITED); val synchronized = Channel<Unit>(Channel.UNLIMITED)
                val account = object : AccountDirectory {
                    override fun identity() = CloudIdentity("account", "device", "alias")
                    override suspend fun hosts() = listOf(host)
                    override suspend fun verify() {}
                    override fun revoke() { error("PENDING must not revoke identity") }
                }
                val controller = SessionController(account, HostPins(MemoryStore()), { _, _, _ ->
                    dials.incrementAndGet()
                    if (relayPending && !approved.get()) fail(FailureKind.PENDING, "pending")
                    Frames()
                }, {
                    if (!approved.get()) fail(FailureKind.PENDING, "pending")
                    synchronized.send(Unit); awaitCancellation()
                }, {}, pause = { millis ->
                    val wait = Wait(millis); waits.send(wait)
                    try { wait.release.await() } finally { wait.finished.complete(Unit) }
                }, jitter = { error("PENDING must not enter normal backoff") })
                suspend fun pending(count: Int): Wait {
                    val wait = waits.receive()
                    assertEquals(30_000L, wait.millis); assertEquals(count, dials.get())
                    assertEquals(FailureKind.PENDING, assertIs<SessionState.Blocked>(controller.state.value).failure.kind)
                    return wait
                }
                try {
                    controller.foreground(); var wait = pending(1)
                    wait.release.complete(Unit); wait = pending(2)
                    controller.background(); wait.finished.await(); wait.release.complete(Unit)
                    assertEquals(2, dials.get()); assertTrue(waits.tryReceive().isFailure)
                    controller.foreground(); wait = pending(3)
                    controller.networkChanged(false); wait.finished.await(); wait.release.complete(Unit)
                    assertEquals(3, dials.get()); assertTrue(waits.tryReceive().isFailure)
                    controller.networkChanged(true); wait = pending(4)
                    approved.set(true); wait.release.complete(Unit); synchronized.receive()
                    assertEquals(5, dials.get()); assertIs<SessionState.Ready>(controller.state.value)
                    assertTrue(waits.tryReceive().isFailure)
                } finally { controller.close() }
            }
        }
    }
}
