package ai.heya.android.protocol

import java.math.BigDecimal
import kotlin.test.*

class CodecTest {
    @Test fun tunnelHeadersMatchTestvectorsAndPreserveDuplicateHeaders() {
        val vectors = Json.decode(javaClass.getResourceAsStream("/testvectors.json")!!.use { it.readBytes() }) as Map<*, *>
        assertContentEquals(unhex(vectors["c2hPlain"] as String), TunnelFrame.requestHead(1, "GET", "/api/me", emptyList()).encode())
        assertContentEquals(unhex(vectors["h2cPlain"] as String), TunnelFrame.responseHead(1, 200, listOf("Content-Type" to "application/json")).encode())
        val headers = listOf("x" to "1", "x" to "2")
        val frame = TunnelFrame.requestHead(0xffffffffL, "GET", "/api/me?a=%2f", headers)
        val decoded = TunnelFrame.decode(frame.encode())
        assertEquals(0xffffffffL, decoded.streamId)
        val json = Json.decode(decoded.body) as Map<*, *>
        assertEquals(listOf(listOf("x", "1"), listOf("x", "2")), json["headers"])
        assertEquals("/api/me?a=%2f", json["path"])
    }

    @Test fun tunnelAllTypesIncluding0x13CancelAndUnsignedId() {
        assertContentEquals(unhex("1301020304"), TunnelFrame(FrameType.CANCEL, 0x01020304).encode())
        for (type in FrameType.entries) {
            val frame = TunnelFrame(type, 1)
            assertEquals(type, TunnelFrame.decode(frame.encode()).type)
        }
        val input = byteArrayOf(1, 2)
        val frame = TunnelFrame(FrameType.REQUEST_BODY, 1, input)
        input.fill(0); frame.body.fill(0)
        assertContentEquals(byteArrayOf(1, 2), frame.body)
    }

    @Test fun tunnelRejectsTruncationUnknownTypeInvalidIdAndPayload() {
        assertFails { TunnelFrame.decode(byteArrayOf(0x20, 0, 0)) }
        assertNull(TunnelFrame.decode(unhex("ff00000001")).type)
        assertFails { TunnelFrame(FrameType.CANCEL, 0) }
        assertFails { TunnelFrame(FrameType.CANCEL, 0x100000000L) }
        assertFails { TunnelFrame(FrameType.CANCEL, 1, byteArrayOf(1)) }
        assertFails { TunnelFrame(FrameType.REQUEST_BODY, 1, ByteArray(65537)) }
        assertFails { TunnelFrame.requestHead(1, "GET", "relative", emptyList()) }
        assertEquals(65541, TunnelFrame(FrameType.RESPONSE_BODY, 1, ByteArray(65536)).encode().size)
    }

    @Test fun jsonRoundTripsUnicodeEscapesNumbersAndUnknownFields() {
        val expected = linkedMapOf("text" to "你好🙂\n\t\"\\\b", "long" to Long.MAX_VALUE,
            "decimal" to BigDecimal("1.25"), "nested" to listOf(true, false, null), "unknown" to "kept")
        assertEquals(expected, Json.decode(Json.encode(expected)))
        assertEquals("🙂", Json.decode("\"\\ud83d\\ude42\"".toByteArray()))
        assertEquals(BigDecimal("1e3"), Json.decode("1e3".toByteArray()))
    }

    @Test fun jsonRejectsMalformedOrUnboundedInput() {
        for (text in listOf("{\"a\":1,\"a\":2}", "[1,]", "01", "1.", "1e", "true false", "\"\\u+001\"", "\"\n\"", "[[[")) {
            assertFails(text) { Json.decode(text.toByteArray()) }
        }
        assertFails { Json.decode(byteArrayOf(0x22, 0xff.toByte(), 0x22)) }
        assertFails { Json.decode(("[".repeat(65) + "0" + "]".repeat(65)).toByteArray()) }
        assertFails { Json.decode(ByteArray(Json.MAX_BYTES + 1)) }
        assertFails { Json.encode(Double.NaN) }
    }
}
