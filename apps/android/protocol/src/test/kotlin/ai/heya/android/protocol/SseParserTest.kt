package ai.heya.android.protocol

import kotlin.test.*

class SseParserTest {
    @Test fun invalidUtf8IsTerminalInsteadOfAdvancingWithReplacementText() {
        val parser = SseParser()
        assertFails { parser.feed("id: 7\ndata: ".toByteArray() + byteArrayOf(0xc0.toByte(), 0xaf.toByte(), 10, 10)) }
        assertFails { parser.feed("data: valid\n\n".toByteArray()) }
    }
    private val stream = "\uFEFF: heartbeat\r\nid: 42\r\nevent: delta\r\ndata: 你好🙂\r\ndata: second\r\n\r\n: ping\n\ndata: next\n\n".toByteArray()
    private val expected = listOf(Comment("heartbeat"), SseEvent("delta", "你好🙂\nsecond", "42"), Comment("ping"), SseEvent("message", "next", null))

    @Test fun sseCrlfMultilineHeartbeatAndUtf8AtEverySplit() {
        for (split in 0..stream.size) {
            val parser = SseParser()
            assertEquals(expected, parser.feed(stream.copyOfRange(0, split)) + parser.feed(stream.copyOfRange(split, stream.size)), "split=$split")
        }
    }

    @Test fun sseCoalescedAndSingleByteChunks() {
        assertEquals(expected, SseParser().feed(stream))
        val parser = SseParser()
        assertEquals(expected, stream.flatMap { parser.feed(byteArrayOf(it)) })
    }

    @Test fun sseBareCrEmptyDataIdResetRetryAndUnknownFields() {
        val parser = SseParser()
        val input = "id: old\rretry: 1500\runknown: ignored\rdata\r\rid: bad\u0000id\rdata: x\r\rid:\rdata:  two spaces\r\r"
        assertEquals(listOf(SseEvent("message", "", "old"), SseEvent("message", "x", null), SseEvent("message", " two spaces", "")), parser.feed(input.toByteArray()))
        assertEquals("", parser.lastEventId)
        assertEquals(1500L, parser.retryMillis)
        parser.feed("retry: -1\nretry: 999999999999999999999999\n\n".toByteArray())
        assertEquals(1500L, parser.retryMillis)
    }

    @Test fun sseIncompleteEofDoesNotDispatchAndLimitsAreTerminal() {
        val parser = SseParser()
        assertEquals(emptyList(), parser.feed("data: unfinished\n".toByteArray()))
        parser.end()
        assertFails { parser.feed("\n".toByteArray()) }
        val longLine = SseParser(8)
        assertFails { longLine.feed("data: abc".toByteArray()) }
        assertFails { longLine.feed(byteArrayOf()) }
        val event = SseParser(16)
        assertFails { event.feed("data: 12345678\ndata: 12345678\n\n".toByteArray()) }
    }
}
