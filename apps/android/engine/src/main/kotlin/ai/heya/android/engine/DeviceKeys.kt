package ai.heya.android.engine

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

internal interface DeviceKeys {
    fun createP256(): String
    fun publicX963(alias: String): ByteArray
    fun signSha256Der(alias: String, message: ByteArray): ByteArray
    fun delete(alias: String)
}
internal class AndroidDeviceKeys : DeviceKeys {
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun createP256(): String {
        val alias = "heya.device.${randomId()}"
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
            initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).setUserAuthenticationRequired(false).build())
        }.generateKeyPair()
        return alias
    }
    override fun publicX963(alias: String): ByteArray = encodeX963(store().getCertificate(alias)?.publicKey as? ECPublicKey
        ?: fail(ai.heya.android.contracts.FailureKind.CRYPTO_UNAVAILABLE))
    override fun signSha256Der(alias: String, message: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run {
        initSign(store().getKey(alias, null) as? java.security.PrivateKey
            ?: fail(ai.heya.android.contracts.FailureKind.CRYPTO_UNAVAILABLE))
        update(message); sign()
    }
    override fun delete(alias: String) { store().deleteEntry(alias) }
}
internal fun encodeX963(key: ECPublicKey): ByteArray {
    require(key.params.curve.field.fieldSize == 256)
    fun coordinate(n: java.math.BigInteger): ByteArray {
        val raw = n.toByteArray().let { if (it.size == 33 && it[0] == 0.toByte()) it.copyOfRange(1, 33) else it }
        require(raw.size <= 32 && n.signum() >= 0)
        return ByteArray(32 - raw.size) + raw
    }
    return byteArrayOf(4) + coordinate(key.w.affineX) + coordinate(key.w.affineY)
}
