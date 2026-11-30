package ai.heya.android

import android.content.Context

/** Release has neither demo data nor a way to select a fake backend. */
internal fun demoGraph(context: Context, name: String?): DemoGraph? = null
