package ai.heya.android.protocol

import java.security.KeyFactory
import java.security.SecureRandom
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement

/** 原始 32 字节、小端 X25519；双方均拒绝全零共享秘密。 */
interface X25519Provider {
    fun scalarMult(privateScalar: ByteArray, peerPublic: ByteArray): ByteArray

    fun newEphemeral(): EphemeralKey {
        val scalar = ByteArray(32).also { SecureRandom().nextBytes(it) }
        return try { ephemeral(scalar) } finally { scalar.fill(0) }
    }

    /** 固定输入用于协议向量，内部保留独立副本。 */
    fun ephemeral(privateScalar: ByteArray): EphemeralKey = EphemeralKey(this, privateScalar)
}

class EphemeralKey internal constructor(private val provider: X25519Provider, scalar: ByteArray) : AutoCloseable {
    private val secret = scalar.copyOf()
    private var closed = false
    private val publicBytes = provider.scalarMult(secret, ByteArray(32).also { it[0] = 9 })
    val publicRaw: ByteArray get() = publicBytes.copyOf()

    @Synchronized fun sharedSecret(peerPublic: ByteArray): ByteArray {
        check(!closed) { "X25519 key closed" }
        return provider.scalarMult(secret, peerPublic)
    }

    @Synchronized override fun close() { secret.fill(0); closed = true }
}

/** Android API 33+ / JDK 的公开 XDH API；调用方在 engine 按 SDK 选择实现。 */
class SystemX25519Provider : X25519Provider {
    override fun scalarMult(privateScalar: ByteArray, peerPublic: ByteArray): ByteArray {
        require(privateScalar.size == 32 && peerPublic.size == 32) { "X25519 length" }
        // RFC 8410 PKCS / SPKI 包装；避免依赖 Android 尚未提供的 XEC*KeySpec。
        val privateDer = byteArrayOf(0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x6e, 4, 0x22, 4, 0x20) + privateScalar
        val publicRaw = peerPublic.copyOf().also { it[31] = (it[31].toInt() and 127).toByte() }
        val publicDer = byteArrayOf(0x30, 0x2a, 0x30, 5, 6, 3, 0x2b, 0x65, 0x6e, 3, 0x21, 0) + publicRaw
        try {
            val factory = KeyFactory.getInstance("XDH")
            val agreement = KeyAgreement.getInstance("XDH")
            agreement.init(factory.generatePrivate(PKCS8EncodedKeySpec(privateDer)))
            agreement.doPhase(factory.generatePublic(X509EncodedKeySpec(publicDer)), true)
            return checkedSecret(agreement.generateSecret())
        } finally { privateDer.fill(0) }
    }
}

internal fun checkedSecret(secret: ByteArray): ByteArray {
    var combined = 0
    for (b in secret) combined = combined or b.toInt()
    require(secret.size == 32 && combined != 0) { "Invalid X25519 shared secret" }
    return secret
}
