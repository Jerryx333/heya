package ai.heya.android.engine

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.SecureRandom

internal data class WsFrame(val opcode: Int, val final: Boolean, val payload: ByteArray)
internal object WsFrames {
    const val MAX_MESSAGE = 1024 * 1024
    fun encode(opcode: Int, payload: ByteArray, final: Boolean = true, mask: ByteArray = ByteArray(4).also { SecureRandom().nextBytes(it) }): ByteArray {
        require(mask.size == 4 && payload.size <= MAX_MESSAGE && opcode in setOf(0, 1, 2, 8, 9, 10))
        require(opcode < 8 || final && payload.size <= 125)
        val output = ByteArrayOutputStream()
        output.write((if (final) 128 else 0) or opcode)
        when {
            payload.size < 126 -> output.write(128 or payload.size)
            payload.size <= 65535 -> { output.write(128 or 126); output.write(payload.size ushr 8); output.write(payload.size) }
            else -> { output.write(128 or 127); output.write(ByteBuffer.allocate(8).putLong(payload.size.toLong()).array()) }
        }
        output.write(mask)
        output.write(ByteArray(payload.size) { (payload[it].toInt() xor mask[it % 4].toInt()).toByte() })
        return output.toByteArray()
    }
    fun read(input: InputStream, expectMasked: Boolean = false): WsFrame {
        fun byte(): Int = input.read().also { if (it < 0) throw EOFException() }
        val first = byte(); val second = byte()
        require(first and 0x70 == 0) { "Unexpected WebSocket extension" }
        val opcode = first and 15; val final = first and 128 != 0
        require(opcode in setOf(0, 1, 2, 8, 9, 10))
        require((second and 128 != 0) == expectMasked) { "Invalid WebSocket mask" }
        val sizeCode = second and 127
        var length = sizeCode.toLong()
        if (sizeCode == 126) { length = (byte() shl 8 or byte()).toLong(); require(length >= 126) }
        if (sizeCode == 127) {
            length = 0
            repeat(8) { index -> val next = byte(); if (index == 0) require(next < 128); length = (length shl 8) or next.toLong() }
            require(length >= 65536)
        }
        require(length <= MAX_MESSAGE && (opcode < 8 || final && length <= 125)) { "WebSocket frame too large" }
        val mask = if (expectMasked) ByteArray(4) { byte().toByte() } else byteArrayOf()
        val body = ByteArray(length.toInt())
        var at = 0
        while (at < body.size) { val count = input.read(body, at, body.size - at); if (count < 0) throw EOFException(); at += count }
        if (expectMasked) body.indices.forEach { body[it] = (body[it].toInt() xor mask[it % 4].toInt()).toByte() }
        if (opcode == 8) validateClose(body)
        return WsFrame(opcode, final, body)
    }
    fun utf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
    fun validateClose(body: ByteArray) {
        require(body.size != 1)
        if (body.isEmpty()) return
        val code = ((body[0].toInt() and 255) shl 8) or (body[1].toInt() and 255)
        require(code in 3000..4999 || code in 1000..1014 && code !in setOf(1004, 1005, 1006))
        utf8(body.copyOfRange(2, body.size))
    }
}
internal sealed interface SocketMessage {
    data class Text(val value: String) : SocketMessage
    data class Binary(val value: ByteArray) : SocketMessage
}
/** 控制帧不打断正在聚合的数据消息；累积上限不能被分片绕过。 */
internal class WsAssembler {
    private var opcode: Int? = null
    private var bytes = ByteArrayOutputStream()
    fun accept(frame: WsFrame): SocketMessage? {
        if (frame.opcode >= 8) return null
        if (frame.opcode == 0) require(opcode != null) else { require(opcode == null); opcode = frame.opcode }
        require(frame.payload.size <= WsFrames.MAX_MESSAGE - bytes.size())
        bytes.write(frame.payload)
        if (!frame.final) return null
        val all = bytes.toByteArray(); val type = opcode
        opcode = null; bytes = ByteArrayOutputStream()
        return if (type == 1) SocketMessage.Text(WsFrames.utf8(all)) else SocketMessage.Binary(all)
    }
}
