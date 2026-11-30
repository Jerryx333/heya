package ai.heya.android.engine

import java.io.ByteArrayInputStream
import kotlin.test.*

class WssTest {
    @Test fun clientMaskLengthAndSplitReads() {
        for (size in listOf(0, 1, 125, 126, 65535, 65536, 1024 * 1024)) {
            val payload = ByteArray(size) { it.toByte() }
            val encoded = WsFrames.encode(2, payload, mask = byteArrayOf(1, 2, 3, 4))
            val oneByteAtATime = object : ByteArrayInputStream(encoded) {
                override fun read(b: ByteArray, off: Int, len: Int) = super.read(b, off, minOf(len, 1))
            }
            assertContentEquals(payload, WsFrames.read(oneByteAtATime, true).payload)
            assertFails { WsFrames.read(ByteArrayInputStream(encoded)) }
        }
    }
    @Test fun fragmentationAllowsControlFramesAndChecksUtf8AtMessageBoundary() {
        val parser = WsAssembler()
        val bytes = "你好".toByteArray()
        assertNull(parser.accept(WsFrame(1, false, bytes.copyOfRange(0, 1))))
        assertNull(parser.accept(WsFrame(9, true, byteArrayOf(7))))
        assertNull(parser.accept(WsFrame(10, true, byteArrayOf(7))))
        assertEquals(SocketMessage.Text("你好"), parser.accept(WsFrame(0, true, bytes.copyOfRange(1, bytes.size))))
        assertFails { parser.accept(WsFrame(0, true, byteArrayOf())) }
        assertFails { WsAssembler().accept(WsFrame(1, true, byteArrayOf(0xc0.toByte(), 0xaf.toByte()))) }
    }
    @Test fun illegalControlLengthsAndAggregateLimits() {
        assertFails { WsFrames.read(ByteArrayInputStream(byteArrayOf(9, 0))) }
        assertFails { WsFrames.read(ByteArrayInputStream(byteArrayOf(0x89.toByte(), 126, 0, 126))) }
        assertFails { WsFrames.read(ByteArrayInputStream(byteArrayOf(0xc1.toByte(), 0))) }
        assertFails { WsFrames.read(ByteArrayInputStream(byteArrayOf(0x82.toByte(), 127, 0x80.toByte(), 0, 0, 0, 0, 0, 0, 0))) }
        assertFails { WsFrames.validateClose(byteArrayOf(1)) }
        assertFails { WsFrames.validateClose(byteArrayOf(3, 0xed.toByte())) } // 1005 must never be sent.
        WsFrames.validateClose(byteArrayOf(3, 0xe8.toByte()) + "再见".toByteArray())
        val parser = WsAssembler()
        parser.accept(WsFrame(2, false, ByteArray(WsFrames.MAX_MESSAGE)))
        assertFails { parser.accept(WsFrame(0, true, byteArrayOf(1))) }
    }
    @Test fun validatesHandshakeAndKeepsFirstFrame() {
        val key = "dGhlIHNhbXBsZSBub25jZQ=="
        val headers = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n"
        WssSocket.verifyUpgrade(headers, key)
        val input = ByteArrayInputStream(headers.toByteArray() + byteArrayOf(0x82.toByte(), 0))
        assertEquals(headers, WssSocket.readHeaders(input)); assertEquals(0x82, input.read())
        assertFails { WssSocket.verifyUpgrade(headers.replace("101", "302"), key) }
        assertFails { WssSocket.verifyUpgrade(headers.replace("s3pPL", "wrong"), key) }
        assertFails { WssSocket.verifyUpgrade(headers.replace("\r\n\r\n", "\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n"), key) }
    }
}
