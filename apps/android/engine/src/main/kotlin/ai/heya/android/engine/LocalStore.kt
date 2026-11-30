package ai.heya.android.engine

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import ai.heya.android.contracts.FailureKind
import ai.heya.android.protocol.Json
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class ObjectKey(val type: String, val scope: String = "", val id: String = "") {
    fun aad(): ByteArray = Json.encode(listOf("heya-local", 1, type, scope, id))
    fun fileName(): String = MessageDigest.getInstance("SHA-256").digest(aad()).joinToString("") { "%02x".format(it) }
}
internal interface LocalStore {
    fun read(key: ObjectKey): ByteArray?
    fun write(key: ObjectKey, value: ByteArray)
    fun delete(key: ObjectKey)
    fun destroyIdentity()
}
internal interface StorageKey {
    fun existing(): SecretKey?
    fun create(): SecretKey
    fun destroy()
}
internal class AndroidStorageKey(private val alias: String = "heya.local.v1") : StorageKey {
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun existing(): SecretKey? = store().getKey(alias, null) as? SecretKey
    override fun create(): SecretKey = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        generateKey()
    }
    override fun destroy() { store().deleteEntry(alias) }
}
/** 平台文件提交薄层；Envelope 本身可用 JDK provider 离线验证。 */
internal class AndroidLocalStore(context: Context, private val keys: StorageKey = AndroidStorageKey()) : LocalStore {
    private val root = File(context.noBackupFilesDir, "engine-v1").apply { check(mkdirs() || isDirectory) }
    private fun file(key: ObjectKey) = AtomicFile(File(root, key.fileName()))
    @Synchronized override fun read(key: ObjectKey): ByteArray? = storage {
        val file = file(key)
        val encrypted = try { file.readFully() } catch (e: java.io.FileNotFoundException) {
            if (file.baseFile.exists() || File(file.baseFile.path + ".bak").exists()) throw e else return@storage null
        }
        Envelope.open(keys.existing() ?: fail(FailureKind.STORAGE, "key-missing"), key, encrypted)
    }
    @Synchronized override fun write(key: ObjectKey, value: ByteArray) = storage {
        val secret = keys.existing() ?: if (root.listFiles().orEmpty().isNotEmpty()) fail(FailureKind.STORAGE, "key-missing") else keys.create()
        val encrypted = Envelope.seal(secret, key, value)
        val target = file(key)
        val stream = target.startWrite()
        try { stream.write(encrypted); target.finishWrite(stream) } catch (e: Exception) { target.failWrite(stream); throw e }
    }
    @Synchronized override fun delete(key: ObjectKey) = storage { file(key).delete() }
    @Synchronized override fun destroyIdentity() = storage {
        keys.destroy()
        root.listFiles().orEmpty().forEach { check(it.delete()) }
    }
    private fun <T> storage(block: () -> T): T = try { block() } catch (e: EngineException) { throw e }
    catch (_: Exception) { fail(FailureKind.STORAGE, "local-store") }
}
internal object Envelope {
    private val header = byteArrayOf(0x48, 0x59, 0x41, 1)
    fun seal(secret: SecretKey, key: ObjectKey, plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secret)
        cipher.updateAAD(key.aad())
        check(cipher.iv.size == 12)
        return header + cipher.iv + cipher.doFinal(plaintext)
    }
    fun open(secret: SecretKey, key: ObjectKey, envelope: ByteArray): ByteArray {
        require(envelope.size >= 32 && envelope.copyOfRange(0, 4).contentEquals(header))
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, envelope.copyOfRange(4, 16)))
        cipher.updateAAD(key.aad())
        return cipher.doFinal(envelope, 16, envelope.size - 16)
    }
}
