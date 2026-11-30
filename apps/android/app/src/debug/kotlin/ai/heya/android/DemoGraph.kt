package ai.heya.android

import android.content.Context
import ai.heya.android.demo.FakeHeya

internal fun demoGraph(context: Context, name: String?): DemoGraph? {
    if (name == null) return null
    val fake = FakeHeya(context, name)
    return DemoGraph(fake.services, when (name) {
        "new" -> "new"
        "task", "approval" -> "task/1"
        "closed-task" -> "task/8"
        "question" -> "task/2"
        "multiple" -> "task/3"
        "plan" -> "task/4"
        "failed-message", "unknown-message" -> "task/6"
        "settings" -> "settings"
        "cards" -> "cards"
        else -> "home"
    })
}
