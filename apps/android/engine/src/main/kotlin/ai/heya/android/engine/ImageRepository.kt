package ai.heya.android.engine

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import java.io.ByteArrayInputStream
import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import java.io.ByteArrayOutputStream

internal class ImageRepository(private val store: LocalStore, private val api: HeyaApi, private val sync: EventSynchronizer,
    private val cache: AttachmentCache) : Images, ImageResolver {
    private val uploads = Semaphore(2)
    private val downloads = Semaphore(2)
    private fun valid(scope: HostScope) = sync.currentScope() == scope
    private fun write(scope: HostScope, key: ObjectKey, bytes: ByteArray) = sync.withScope(scope) { store.write(key, bytes) }
    override suspend fun load(scope: HostScope, attachment: Attachment): Outcome<Bytes> = outcome {
        withContext(Dispatchers.IO) { downloads.withPermit {
            if (!ATTACHMENT_PATH.matches("/api/attachments/${attachment.id}") || attachment.mime !in IMAGE_MIMES)
                fail(FailureKind.INVALID, "image-metadata")
            if (attachment.size !in 1..MAX_IMAGE_BYTES.toLong()) fail(FailureKind.TOO_LARGE, "image-size")
            val cached = sync.withScope(scope) { cache.read(scope, attachment) }
            if (cached != null) return@withPermit Bytes(cached)
            val response = api.raw(scope, "GET", "/api/attachments/${attachment.id}")
            sync.withScope(scope) {
                if (response.status != 200) throw EngineException(response.failure())
                val bytes = response.body.copy()
                if (bytes.size > MAX_IMAGE_BYTES) fail(FailureKind.TOO_LARGE, "image-size")
                val mime = response.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
                val length = response.header("Content-Length")
                if (mime != attachment.mime || (length != null && length.toLongOrNull() != attachment.size) || !validImage(bytes, attachment))
                    fail(FailureKind.PROTOCOL, "image-content")
                cache.write(scope, attachment, bytes)
                Bytes(bytes)
            }
        } }
    }
    fun clearCache() = cache.clear()
    override suspend fun stage(scope: HostScope, encoded: Bytes): Outcome<StagedImage> = outcome {
        require(valid(scope))
        val bytes = withContext(Dispatchers.Default) {
            val input = encoded.copy(); require(input.size <= 32 * 1024 * 1024)
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(input, 0, input.size, options)
            require(options.outWidth > 0 && options.outHeight > 0 && options.outWidth.toLong() * options.outHeight <= 100_000_000)
            options.inJustDecodeBounds = false; options.inSampleSize = 1
            while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 2560) options.inSampleSize = maxOf(1, options.inSampleSize) * 2
            val bitmap = BitmapFactory.decodeByteArray(input, 0, input.size, options) ?: fail(FailureKind.INVALID, "image")
            try {
                val orientation = ExifInterface(ByteArrayInputStream(input)).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)
                encodeUprightImage(bitmap, orientation, { source, values ->
                    val matrix = Matrix().apply { setValues(values) }
                    Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
                }, { upright -> ByteArrayOutputStream().also { check(upright.compress(Bitmap.CompressFormat.JPEG, 88, it)) }.toByteArray() }, { it.recycle() })
            } finally { bitmap.recycle() }
        }
        require(valid(scope) && bytes.size <= 8 * 1024 * 1024)
        val image = StagedImage(randomId(), "image/jpeg", bytes.size.toLong())
        write(scope, ObjectKey("image", scope.storageScope(), image.localId), bytes)
        image
    }
    override suspend fun discard(scope: HostScope, image: StagedImage): Outcome<Unit> = outcome {
        sync.withScope(scope) { store.delete(ObjectKey("image", scope.storageScope(), image.localId)); store.delete(ObjectKey("upload", scope.storageScope(), image.localId)) }
    }
    override suspend fun confirmed(scope: HostScope, images: List<StagedImage>) { images.forEach { discard(scope, it).get() } }
    override suspend fun resolve(scope: HostScope, images: List<StagedImage>): List<String> {
        require(images.size <= 20 && images.map { it.localId }.distinct().size == images.size)
        return images.map { image -> uploads.withPermit {
            require(valid(scope))
            val key = ObjectKey("upload", scope.storageScope(), image.localId)
            val prior = store.read(key)?.let { json(it) }
            if (prior?.get("stage") == "confirmed") return@withPermit prior.str("id")
            val attempt = ((prior?.get("attempts") as? Number)?.toInt() ?: if (prior != null) 1 else 0) + 1
            if (attempt > 3) fail(FailureKind.CONFLICT, "upload-retry-exhausted")
            val bytes = store.read(ObjectKey("image", scope.storageScope(), image.localId)) ?: fail(FailureKind.STORAGE, "image-missing")
            write(scope, key, Json.encode(mapOf("stage" to "sending", "attempts" to attempt)))
            val result = outcome { api.upload(scope, Bytes(bytes), image.mime) }
            require(valid(scope))
            when (result) {
                is Outcome.Success -> {
                    if (result.value.status !in 200..299) {
                        val f = result.value.failure()
                        write(scope, key, Json.encode(mapOf("stage" to if (f.delivery == Delivery.NOT_SENT) "rejected" else "unknown", "attempts" to attempt)))
                        throw EngineException(f)
                    }
                    val id = result.value.objectBody().str("id")
                    write(scope, key, Json.encode(mapOf("stage" to "confirmed", "id" to id))); id
                }
                is Outcome.Failed -> { write(scope, key, Json.encode(mapOf("stage" to "unknown", "attempts" to attempt))); throw EngineException(result.failure) }
            }
        } }
    }
}
