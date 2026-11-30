package ai.heya.android.screens

import android.graphics.BitmapFactory
import android.net.Uri
import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException

private const val MAX_INPUT = 20 * 1024 * 1024

@Composable
internal fun ImagePicker(model: HeyaModel, scope: HostScope?, operation: String, images: List<StagedImage>, onImages: (List<StagedImage>) -> Unit, enabled: Boolean) {
    val context = LocalContext.current
    val currentImages by rememberUpdatedState(images)
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(20)) { uris ->
        if (scope != null && uris.isNotEmpty()) model.run(operation, {
            val staged = mutableListOf<StagedImage>()
            try {
                for (uri in uris.take((20 - currentImages.size).coerceAtLeast(0))) {
                    val bytes = readImage(context, uri)
                    when (val result = model.services.images.stage(scope, Bytes(bytes))) {
                        is Outcome.Success -> staged += result.value
                        is Outcome.Failed -> { staged.forEach { model.services.images.discard(scope, it) }; return@run result }
                    }
                }
                Outcome.Success(staged.toList())
            } catch (_: IOException) {
                staged.forEach { model.services.images.discard(scope, it) }
                Outcome.Failed(Failure(FailureKind.INVALID, null, null, Delivery.NOT_SENT))
            } catch (_: SecurityException) {
                staged.forEach { model.services.images.discard(scope, it) }
                Outcome.Failed(Failure(FailureKind.INVALID, null, null, Delivery.NOT_SENT))
            }
        }) { onImages(currentImages + it) }
    }
    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        IconButton({ picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, enabled = enabled && scope != null && images.size < 20) {
            Icon(Icons.Default.Add, stringResource(R.string.add_image))
        }
        if (images.isNotEmpty()) {
            Text(stringResource(R.string.photo_count, images.size), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
            IconButton({
                if (scope != null) model.run(operation, { model.services.images.discard(scope, images.last()) }) { onImages(currentImages.dropLast(1)) }
            }, enabled = enabled) { Icon(Icons.Default.Close, stringResource(R.string.remove_image)) }
        }
    }
}

private fun readImage(context: android.content.Context, uri: Uri): ByteArray {
    return context.contentResolver.openInputStream(uri)?.use { input ->
        val output = ByteArrayOutputStream(); val buffer = ByteArray(8192)
        while (true) { val size = input.read(buffer); if (size < 0) break
            if (output.size() + size > MAX_INPUT) throw IOException("image-size")
            output.write(buffer, 0, size)
        }
        output.toByteArray()
    } ?: throw IOException("image-unavailable")
}

@Composable
internal fun AttachmentView(images: Images, scope: HostScope, attachment: Attachment) {
    var retry by remember { mutableIntStateOf(0) }
    var bitmap by remember(scope, attachment.id) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(scope, attachment.id) { mutableStateOf(false) }
    LaunchedEffect(scope, attachment.id, retry) {
        failed = false
        bitmap = withContext(Dispatchers.IO) {
            when (val result = images.load(scope, attachment)) {
                is Outcome.Failed -> null
                is Outcome.Success -> decodePreview(result.value.copy())
            }
        }
        failed = bitmap == null
    }
    when {
        bitmap != null -> Image(bitmap!!, stringResource(R.string.image), Modifier.fillMaxWidth().heightIn(min = 120.dp, max = 360.dp), contentScale = ContentScale.Fit)
        failed -> Column {
            Text(stringResource(R.string.image_error))
            HeyaButton(stringResource(R.string.retry), { retry++ })
        }
        else -> Loading()
    }
}

/** Decode a bounded thumbnail, rather than allocating a camera-sized ARGB buffer. */
private fun decodePreview(bytes: ByteArray): ImageBitmap? {
    if (bytes.size > MAX_INPUT) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || bounds.outWidth.toLong() * bounds.outHeight > 80_000_000) return null
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1600) sample *= 2
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
}
