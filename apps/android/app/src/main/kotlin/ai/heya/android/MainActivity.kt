package ai.heya.android

import android.content.Intent
import android.os.Bundle
import ai.heya.android.contracts.UiLanguage
import ai.heya.android.screens.HeyaRoot
import ai.heya.android.screens.HeyaServices
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.*
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider

class MainActivity : ComponentActivity() {
    private lateinit var services: HeyaServices
    private var page by mutableStateOf("home")
    private var redirect by mutableStateOf<String?>(null)
    private var graphId by mutableIntStateOf(0)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        configure(intent)
        if (savedInstanceState == null) acceptLogin(intent)
        val app = application as HeyaApplication
        setContent {
            var language by remember { mutableStateOf(app.language) }
            key(graphId) {
                HeyaRoot(services, language, { language = it; app.language = it }, BuildConfig.VERSION_NAME, page, redirect) { redirect = null }
            }
        }
    }
    private fun configure(intent: Intent) {
        val retained = ViewModelProvider(this)[GraphModel::class.java]
        if (retained.graph == null) {
            retained.graph = demoGraph(applicationContext, intent.getStringExtra("demo")) ?: run {
                val engine = (application as HeyaApplication).engine
                DemoGraph(HeyaServices(engine.accounts, UiConnection(applicationContext, engine.connection), engine.tasks, engine.cards, engine.images, engine.browser), "home")
            }
        }
        services = retained.graph!!.services
        page = retained.graph!!.page
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent); setIntent(intent)
        if (BuildConfig.DEBUG && intent.hasExtra("demo")) {
            services.connection.background(); viewModelStore.clear(); configure(intent); graphId++; services.connection.foreground()
        }
        acceptLogin(intent)
    }
    private fun acceptLogin(intent: Intent) { if (intent.action == Intent.ACTION_VIEW) redirect = intent.dataString }
    override fun onStart() { super.onStart(); services.connection.foreground() }
    override fun onStop() { services.connection.background(); super.onStop() }
}

data class DemoGraph(val services: HeyaServices, val page: String)

class GraphModel : ViewModel() { var graph: DemoGraph? = null }
