package ai.heya.android.engine

/** EXIF 1–8 的线性变换；Bitmap.createBitmap 负责把变换后的边界平移到原点。 */
internal fun imageOrientationMatrix(orientation: Int): FloatArray {
    val (a, b, c, d) = when (orientation) {
        2 -> listOf(-1f, 0f, 0f, 1f)
        3 -> listOf(-1f, 0f, 0f, -1f)
        4 -> listOf(1f, 0f, 0f, -1f)
        5 -> listOf(0f, 1f, 1f, 0f)
        6 -> listOf(0f, -1f, 1f, 0f)
        7 -> listOf(0f, -1f, -1f, 0f)
        8 -> listOf(0f, 1f, -1f, 0f)
        else -> listOf(1f, 0f, 0f, 1f)
    }
    return floatArrayOf(a, b, 0f, c, d, 0f, 0f, 0f, 1f)
}

/** 转正必须发生在编码前；变换产生的新位图由这里释放，原图仍由解码方拥有。 */
internal fun <T : Any> encodeUprightImage(source: T, orientation: Int, transform: (T, FloatArray) -> T,
    encode: (T) -> ByteArray, release: (T) -> Unit): ByteArray {
    val upright = transform(source, imageOrientationMatrix(orientation))
    try { return encode(upright) } finally { if (upright !== source) release(upright) }
}
