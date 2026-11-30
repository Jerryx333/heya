package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

internal const val MAX_IMAGE_BYTES = 8 * 1024 * 1024
internal val ATTACHMENT_PATH = Regex("/api/attachments/[0-9a-f]{32}")
internal val IMAGE_MIMES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")

/** App-private cacheDir only. Names bind bytes to account, Mac and attachment metadata. */
internal class AttachmentCache(private val directory: File, private val budget: Long = 50L * 1024 * 1024) {
    private var touched = 0L
    init {
        storage {
            // A killed process can leave an unfinished download; it is never a cache hit.
            directory.listFiles()?.filter { it.isFile && it.name.startsWith("download-") && it.extension == "tmp" }?.forEach(::remove)
            trim()
        }
    }
    private fun file(scope: HostScope, attachment: Attachment): File {
        val key = Json.encode(listOf(scope.accountId, scope.hostId, attachment.id, attachment.mime, attachment.size))
        val hash = MessageDigest.getInstance("SHA-256").digest(key).joinToString("") { "%02x".format(it) }
        return File(directory, "$hash.image")
    }
    private fun entries() = directory.listFiles()?.filter { it.isFile && it.extension == "image" }.orEmpty()
    private fun remove(file: File) { if (file.exists() && !file.delete()) throw IOException("cache-delete") }
    private fun trim(reserve: Long = 0) {
        val files = entries().sortedBy { it.lastModified() }
        var size = files.sumOf { it.length() }
        for (file in files) { if (size + reserve <= budget) break; size -= file.length(); remove(file) }
    }
    private fun touch(file: File) {
        touched = maxOf(System.currentTimeMillis(), touched + 1, entries().maxOfOrNull { it.lastModified() + 1 } ?: 0)
        if (!file.setLastModified(touched)) throw IOException("cache-touch")
    }
    @Synchronized fun read(scope: HostScope, attachment: Attachment): ByteArray? = storage {
        trim()
        val file = file(scope, attachment)
        if (!file.exists()) return@storage null
        if (file.length() != attachment.size || file.length() !in 1..MAX_IMAGE_BYTES.toLong()) {
            remove(file); return@storage null
        }
        val bytes = ByteArray(attachment.size.toInt())
        java.io.DataInputStream(file.inputStream()).use { it.readFully(bytes) }
        if (!validImage(bytes, attachment)) { remove(file); return@storage null }
        touch(file); bytes
    }
    @Synchronized fun write(scope: HostScope, attachment: Attachment, bytes: ByteArray) = storage {
        require(validImage(bytes, attachment) && bytes.size <= budget)
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("cache-directory")
        val target = file(scope, attachment)
        remove(target); trim(bytes.size.toLong())
        val temporary = File.createTempFile("download-", ".tmp", directory)
        try {
            temporary.outputStream().use { it.write(bytes) }
            Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            touch(target)
        } finally { remove(temporary) }
    }
    @Synchronized fun clear() = storage { directory.listFiles()?.forEach(::remove); Unit }
    private fun <T> storage(block: () -> T): T = try { block() }
    catch (_: IOException) { fail(FailureKind.STORAGE, "image-cache") }
}

internal fun validImage(bytes: ByteArray, attachment: Attachment): Boolean {
    if (bytes.size.toLong() != attachment.size || bytes.size !in 1..MAX_IMAGE_BYTES) return false
    fun at(offset: Int, vararg values: Int) = bytes.size >= offset + values.size &&
        values.indices.all { bytes[offset + it].toInt() and 255 == values[it] }
    return when (attachment.mime) {
        "image/png" -> at(0, 137, 80, 78, 71, 13, 10, 26, 10)
        "image/jpeg" -> at(0, 255, 216, 255)
        "image/gif" -> at(0, 71, 73, 70, 56, 55, 97) || at(0, 71, 73, 70, 56, 57, 97)
        "image/webp" -> at(0, 82, 73, 70, 70) && at(8, 87, 69, 66, 80)
        else -> false
    }
}
