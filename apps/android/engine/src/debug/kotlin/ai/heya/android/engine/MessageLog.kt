package ai.heya.android.engine

internal object MessageLog {
    fun event(value: String) { android.util.Log.d("HeyaSend", value) }
}
