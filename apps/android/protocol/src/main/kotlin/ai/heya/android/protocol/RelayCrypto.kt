package ai.heya.android.protocol

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class RelayAuthenticationException : java.security.GeneralSecurityException("Relay authentication failed")

/** 一个握手只可完成一次（包括失败）；取得临时钥匙的所有权，结束时擦除。 */
class RelayHandshake(hostPublic: ByteArray, private val ephemeral: EphemeralKey) : AutoCloseable {
    private val host = hostPublic.copyOf().also { require(it.size == 32) { "Host key length" } }
    private var finished = false
    val clientHello: ByteArray get() = byteArrayOf(1) + ephemeral.publicRaw

    @Synchronized fun finish(hostHello: ByteArray): RelayCipher {
        check(!finished) { "Handshake finished" }
        finished = true
        try {
            require(hostHello.size == 33 + CONFIRMATION.size + 16 && hostHello[0] == 2.toByte()) { "Invalid host hello" }
            val f = hostHello.copyOfRange(1, 33)
            val dh1 = ephemeral.sharedSecret(host)
            try {
                val dh2 = ephemeral.sharedSecret(f)
                val keys = try { relayKeys(host, ephemeral.publicRaw, f, dh1, dh2) } finally { dh2.fill(0) }
                try {
                    return withSessionKeys(keys) { tx, rx ->
                        val received = aead(false, rx, 0u, hostHello.copyOfRange(33, hostHello.size))
                        try { require(MessageDigest.isEqual(received, CONFIRMATION)) { "Invalid confirmation" } }
                        finally { received.fill(0) }
                        RelayCipher(tx, rx, 0u, 1u)
                    }
                } finally { keys.fill(0) }
            } finally { dh1.fill(0) }
        } catch (_: Exception) { throw RelayAuthenticationException() } finally { ephemeral.close() }
    }

    @Synchronized override fun close() { finished = true; ephemeral.close() }

    companion object {
        fun hostId(publicKey: ByteArray): String {
            require(publicKey.size == 32) { "Host key length" }
            return Base64.getUrlEncoder().withoutPadding().encodeToString(sha256(publicKey).copyOf(16))
        }
    }
}

/** 每个方向有独立计数；失败关闭整个会话，禁止重用 nonce 或跳过坏帧。 */
class RelayCipher internal constructor(sendKey: ByteArray, receiveKey: ByteArray, send: ULong, receive: ULong) : AutoCloseable {
    private val tx = sendKey.copyOf()
    private val rx = receiveKey.copyOf()
    internal var sendCounter = send
        private set
    internal var receiveCounter = receive
        private set
    private var closed = false

    @Synchronized fun encrypt(plain: ByteArray): ByteArray = guarded {
        require(plain.size <= MAX_FRAME - 17) { "Relay frame too large" }
        check(sendCounter != ULong.MAX_VALUE) { "Relay counter exhausted" }
        val result = byteArrayOf(3) + aead(true, tx, sendCounter, plain)
        sendCounter++
        result
    }

    @Synchronized fun decrypt(frame: ByteArray): ByteArray = guarded {
        try {
            require(frame.size in 17..MAX_FRAME && frame[0] == 3.toByte()) { "Invalid relay frame" }
            check(receiveCounter != ULong.MAX_VALUE) { "Relay counter exhausted" }
            val result = aead(false, rx, receiveCounter, frame.copyOfRange(1, frame.size))
            receiveCounter++
            result
        } catch (_: Exception) { throw RelayAuthenticationException() }
    }

    private inline fun guarded(block: () -> ByteArray): ByteArray {
        check(!closed) { "Relay session closed" }
        try { return block() } catch (e: Exception) { close(); throw e }
    }

    @Synchronized override fun close() { closed = true; tx.fill(0); rx.fill(0) }
    companion object { const val MAX_FRAME = 1024 * 1024 }
}

internal val CONFIRMATION = "heya-relay-v1 ok".toByteArray(Charsets.UTF_8)
internal fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)
internal fun hex(data: ByteArray): String = data.joinToString("") { "%02x".format(it.toInt() and 255) }

internal fun relayKeys(host: ByteArray, e: ByteArray, f: ByteArray, dh1: ByteArray, dh2: ByteArray,
    mac: (ByteArray, ByteArray) -> ByteArray = ::hmac): ByteArray {
    val salt = sha256("heya-relay-v1".toByteArray() + host + e + f)
    val ikm = dh1 + dh2
    val prk = try { mac(salt, ikm) } finally { ikm.fill(0) }
    val info = "heya-relay-v1 keys".toByteArray()
    try {
        val t1 = mac(prk, info + byteArrayOf(1))
        try {
            val input = t1 + info + byteArrayOf(2)
            val t2 = try { mac(prk, input) } finally { input.fill(0) }
            try { return t1 + t2 } finally { t2.fill(0) }
        } finally { t1.fill(0) }
    } finally { prk.fill(0) }
}

private fun hmac(key: ByteArray, bytes: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256")); doFinal(bytes)
}

internal fun aead(encrypt: Boolean, key: ByteArray, counter: ULong, bytes: ByteArray): ByteArray {
    val nonce = ByteBuffer.allocate(12).putInt(0).putLong(counter.toLong()).array()
    return Cipher.getInstance("AES/GCM/NoPadding").run {
        init(if (encrypt) Cipher.ENCRYPT_MODE else Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        doFinal(bytes)
    }
}

/** 仅在回调期间借用方向密钥，RelayCipher 必须自行复制；确认失败也擦除。 */
internal fun <T> withSessionKeys(keys: ByteArray, block: (ByteArray, ByteArray) -> T): T {
    require(keys.size == 64)
    val tx = keys.copyOfRange(0, 32)
    val rx = keys.copyOfRange(32, 64)
    try { return block(tx, rx) } finally { tx.fill(0); rx.fill(0) }
}
