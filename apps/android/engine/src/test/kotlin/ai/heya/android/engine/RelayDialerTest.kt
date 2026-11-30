package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import ai.heya.android.protocol.TweetNaClX25519Provider
import kotlinx.coroutines.runBlocking
import kotlin.test.*

class RelayDialerTest {
    @Test fun firstDialHasTwoRoundsReconnectThreeWithIosBackoff() = runBlocking {
        for (reconnect in listOf(false, true)) {
            var attempts = 0; val pauses = mutableListOf<Long>()
            val dialer = RelayDialer(testNodeOrder(), FakeKeys(), SocketFactory { attempts++; fail(FailureKind.NETWORK) }, TweetNaClX25519Provider(), pause = { pauses.add(it) })
            val result = outcome { dialer.dial(CloudIdentity("a", "d", "key"), Host("h", "Mac", Bytes(ByteArray(32)), true), reconnect) }
            assertIs<Outcome.Failed>(result)
            assertEquals(if (reconnect) 6 else 4, attempts)
            assertEquals(if (reconnect) listOf(500L, 1500L) else emptyList(), pauses.filter { it != 250L })
        }
    }
    @Test fun challengeSignatureIsBoundToNodeAndChangedHostKeyAbortsBeforeDh() = runBlocking {
        val keys = FakeKeys(); val alias = keys.createP256(); var closed = 0; var binarySends = 0
        val nodes = testNodeOrder().nodes.take(1)
        var read = 0
        val socket = object : RelaySocket {
            override suspend fun sendText(value: String) {
                val hello = json(value.toByteArray()); assertEquals("hello", hello["t"]); assertEquals(2L, hello["v"])
                val message = "heya-relay-v2\n${nodes[0].id.wire}\nchallenge\nclient".toByteArray()
                assertTrue(java.security.Signature.getInstance("SHA256withECDSA").run { initVerify(keys.pairs.getValue(alias).public); update(message); verify(unb64(hello.str("sig"))) })
            }
            override suspend fun sendBinary(value: ByteArray) { binarySends++ }
            override suspend fun receive(): SocketMessage = SocketMessage.Text(Json.encode(if (read++ == 0) mapOf("t" to "challenge", "node" to nodes[0].id.wire, "n" to "challenge")
                else mapOf("t" to "ready", "hosts" to listOf(mapOf("id" to "h", "hostKey" to b64(ByteArray(32) { 2 }))))).toString(Charsets.UTF_8))
            override fun close() { closed++ }
        }
        val dialer = RelayDialer(NodeOrder(nodes), keys, SocketFactory { socket }, TweetNaClX25519Provider())
        val result = outcome { dialer.dial(CloudIdentity("a", "d", alias), Host("h", "Mac", Bytes(ByteArray(32) { 1 }), true), false) }
        assertEquals(FailureKind.HOST_KEY_CHANGED, (result as Outcome.Failed).failure.kind)
        assertEquals(1, closed); assertEquals(0, binarySends)
    }
    @Test fun firstRoundRetriesHostOfflineBeforePatientRound() = runBlocking {
        var now = 0L; var attempts = 0
        val node = testNodeOrder().nodes.take(1)
        val dialer = RelayDialer(NodeOrder(node), FakeKeys(), SocketFactory {
            attempts++
            object : RelaySocket {
                override suspend fun sendText(value: String) {}
                override suspend fun sendBinary(value: ByteArray) {}
                override suspend fun receive() = SocketMessage.Text("{\"t\":\"error\",\"code\":\"host-offline\"}")
                override fun close() {}
            }
        }, TweetNaClX25519Provider(), pause = { now += it }, monotonic = { now }, firstWait = 500, patientWait = 1000)
        val result = outcome { dialer.dial(CloudIdentity("a", "d", "alias"), Host("h", "Mac", Bytes(ByteArray(32)), true), false) }
        assertEquals(FailureKind.HOST_OFFLINE, (result as Outcome.Failed).failure.kind)
        assertEquals(4, attempts); assertEquals(500L, now)
    }
}
