package ai.heya.android

import android.app.Application
import ai.heya.android.contracts.CloudNodeId
import ai.heya.android.contracts.UiLanguage
import ai.heya.android.engine.HeyaEngine

class HeyaApplication : Application() {
    var language: UiLanguage
        get() = runCatching { UiLanguage.valueOf(getSharedPreferences("ui", MODE_PRIVATE).getString("language", null) ?: "SYSTEM") }.getOrDefault(UiLanguage.SYSTEM)
        set(value) { getSharedPreferences("ui", MODE_PRIVATE).edit().putString("language", value.name).apply() }
    val engine: HeyaEngine by lazy { HeyaEngine.create(this, { language }, mapOf(CloudNodeId.CN to BuildConfig.HEYA_CLOUD_CN, CloudNodeId.INTL to BuildConfig.HEYA_CLOUD_INTL)) }
}
