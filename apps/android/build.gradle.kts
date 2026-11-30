plugins {
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.jvm) apply false
}
subprojects {
    dependencyLocking { lockAllConfigurations() }
    tasks.withType<Test>().configureEach { maxParallelForks = 1 }
}
