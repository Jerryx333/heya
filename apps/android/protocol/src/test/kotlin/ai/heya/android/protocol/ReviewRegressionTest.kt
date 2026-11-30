package ai.heya.android.protocol

import kotlin.test.*

class ReviewRegressionTest {
    @Test fun explicitIdDoesNotLeakIntoProgress() {
        val parser = SseParser()
        val frames = parser.feed("id: 5\nevent: event\ndata: {}\n\nevent: progress\ndata: {}\n\n".toByteArray())
        assertNull((frames[1] as SseEvent).id)
        assertEquals("5", parser.lastEventId)
    }
    @Test fun decodePreservesUnknownAndNoncanonicalFrames() {
        for (raw in listOf(unhex("ff00000001"), unhex("220000000001"), unhex("2100000001") + ByteArray(65537))) {
            val decoded = TunnelFrame.decode(raw)
            assertEquals(raw[0].toInt() and 255, decoded.wireType)
            assertContentEquals(raw.copyOfRange(5, raw.size), decoded.body)
        }
    }
    @Test fun jsonRejectsLoneSurrogatesButAcceptsPairs() {
        for (s in listOf("\"\\ud800\"", "\"\\udc00\"", "\"\\ud800x\"")) assertFails { Json.decode(s.toByteArray()) }
        assertEquals("🙂", Json.decode("\"\\ud83d\\ude42\"".toByteArray()))
    }
    @Test fun counterMaxMinusOneSendsOnceThenCloses() {
        RelayCipher(ByteArray(32), ByteArray(32), ULong.MAX_VALUE - 1u, 0u).use {
            assertEquals(17, it.encrypt(byteArrayOf()).size)
            assertEquals(ULong.MAX_VALUE, it.sendCounter)
            assertFails { it.encrypt(byteArrayOf()) }
        }
    }
    @Test fun lowOrderHostEphemeralsHaveOneFailureType() {
        val v = Json.decode(javaClass.getResourceAsStream("/testvectors.json")!!.readBytes()) as Map<*, *>
        val kinds = mutableSetOf<Class<out Throwable>>()
        for (provider in providers()) for (point in listOf(ByteArray(32), ByteArray(32).also { it[0] = 1 })) {
            val hello = unhex(v["hostHello"] as String).also { point.copyInto(it, 1) }
            RelayHandshake(unhex(v["hostPublic"] as String), provider.ephemeral(unhex(v["clientEphemeralPrivate"] as String))).use {
                kinds.add(assertFails { it.finish(hello) }.javaClass)
            }
        }
        assertEquals(1, kinds.size)
    }
    @Test fun sessionKeySlicesAreWipedOnSuccessAndFailure() {
        for (fail in listOf(false, true)) {
            lateinit var tx: ByteArray; lateinit var rx: ByteArray
            val keys = ByteArray(64) { 7 }
            val result = runCatching { withSessionKeys(keys) { send, receive ->
                tx = send; rx = receive
                assertTrue(tx.all { it == 7.toByte() }); assertTrue(rx.all { it == 7.toByte() })
                if (fail) error("Confirmation failed")
            } }
            if (fail) assertEquals("Confirmation failed", assertIs<IllegalStateException>(result.exceptionOrNull()).message)
            else result.getOrThrow()
            assertContentEquals(ByteArray(32), tx); assertContentEquals(ByteArray(32), rx)
        }
    }
    @Test fun malformedAndUnauthenticatedCiphertextsUseHandshakeFailureType() {
        for (frame in listOf(byteArrayOf(), byteArrayOf(3) + ByteArray(16))) {
            RelayCipher(ByteArray(32), ByteArray(32), 0u, 0u).use {
                assertFailsWith<RelayAuthenticationException> { it.decrypt(frame) }
                assertFails { it.encrypt(byteArrayOf()) }
            }
        }
    }

    @Test fun hkdfErasesExtractAndBothExpansionBlocks() {
        val outputs = mutableListOf<ByteArray>(); val inputs = mutableListOf<ByteArray>()
        val result = relayKeys(ByteArray(32), ByteArray(32), ByteArray(32), ByteArray(32) { 8 }, ByteArray(32) { 9 }) { _, input ->
            inputs.add(input)
            ByteArray(32) { (outputs.size + 1).toByte() }.also { outputs.add(it) }
        }
        assertContentEquals(ByteArray(32) { 2 } + ByteArray(32) { 3 }, result)
        outputs.forEach { assertContentEquals(ByteArray(32), it) }
        assertContentEquals(ByteArray(64), inputs[0])
        assertContentEquals(ByteArray(inputs[2].size), inputs[2])
    }

}
