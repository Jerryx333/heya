plugins { alias(libs.plugins.android.application); alias(libs.plugins.kotlin.android); alias(libs.plugins.kotlin.compose) }

val releaseKeystore = file(System.getenv("HEYA_ANDROID_KEYSTORE")
    ?: "${System.getProperty("user.home")}/.config/heya/android-release.jks")
// Resolve secrets only for release/aggregate builds; debug must not open the login keychain.
val releaseRequested = gradle.startParameter.taskNames.any {
    val name = it.substringAfterLast(':')
    name.contains("release", ignoreCase = true) || name in setOf("assemble", "build", "bundle")
}
val releasePassword: String? = if (releaseRequested) {
    check(releaseKeystore.isFile) { "缺少发布钥匙库：请设置 HEYA_ANDROID_KEYSTORE，或先创建 ~/.config/heya/android-release.jks。" }
    check(!gradle.startParameter.isConfigurationCacheRequested) { "发布签名不能启用 configuration cache，避免口令写入文件。" }
    System.getenv("HEYA_ANDROID_KEYSTORE_PASS")?.takeIf { it.isNotEmpty() } ?: run {
        val password = try {
            val process = ProcessBuilder("security", "find-generic-password", "-s", "heya-android-release", "-w",
                "${System.getProperty("user.home")}/Library/Keychains/login.keychain-db")
                .redirectError(ProcessBuilder.Redirect.DISCARD).start()
            val value = process.inputStream.bufferedReader().use { it.readText().trimEnd('\r', '\n') }
            if (process.waitFor() == 0) value.takeIf { it.isNotEmpty() } else null
        } catch (_: java.io.IOException) { null }
        // 后备：钥匙串在 ssh 会话里常是锁着的，读钥匙库旁 0600 的口令文件（同 Mac 更新私钥的存法）
        val passFile = File(releaseKeystore.parentFile, "android-release.pass")
        (password ?: passFile.takeIf { it.isFile }?.readText()?.trimEnd('\r', '\n')?.takeIf { it.isNotEmpty() })
            .let { checkNotNull(it) { "无法读取发布口令：请设置 HEYA_ANDROID_KEYSTORE_PASS、在登录钥匙串保存 heya-android-release，或在钥匙库旁放 0600 的 android-release.pass。" } }
    }
} else null

val debugKeystore = rootProject.file(".gradle-home/debug.keystore")
val generateDebugKeystore by tasks.registering(Exec::class) {
    outputs.file(debugKeystore)
    onlyIf { !debugKeystore.isFile }
    doFirst { debugKeystore.parentFile.mkdirs() }
    // Android's public development-only password; never used for release signing.
    commandLine("${System.getProperty("java.home")}/bin/keytool", "-genkeypair",
        "-keystore", debugKeystore.absolutePath, "-storepass", "android",
        "-keypass", "android", "-alias", "androiddebugkey", "-keyalg", "RSA",
        "-keysize", "2048", "-validity", "10000", "-dname", "CN=Android Debug,O=Android,C=US")
}
val verifyRuntimeDependencies by tasks.registering {
    doLast {
        val forbidden = configurations.getByName("debugRuntimeClasspath").incoming.resolutionResult.allComponents
            .mapNotNull { it.id as? org.gradle.api.artifacts.component.ModuleComponentIdentifier }.filterNot {
                it.group.startsWith("androidx.") || it.group in setOf("org.jetbrains.kotlin", "org.jetbrains.kotlinx", "org.jetbrains") ||
                    // AndroidX core / profileinstaller 自己依赖的谷歌单接口包（只有 ListenableFuture 一个接口），不是我们选的第三方库
                    (it.group == "com.google.guava" && it.module == "listenablefuture" && it.version == "1.0")
            }
        check(forbidden.isEmpty()) { "APK runtime dependencies outside AndroidX/Kotlin: $forbidden" }
    }
}
tasks.configureEach {
    if (name == "validateSigningDebug") dependsOn(generateDebugKeystore)
    if (name == "assembleDebug") dependsOn(verifyRuntimeDependencies)
}
android {
    buildFeatures { compose = true; buildConfig = true }
    namespace = "ai.heya.android"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    defaultConfig { applicationId = "ai.heya.android"; minSdk = 29; targetSdk = 35; versionCode = 1; versionName = "0.1.0" }
    val cloudDefaults = mapOf("CN" to "https://heya.hiyinni.cn", "INTL" to "https://relay.hiyinni.com")
    val cloudOverrides = cloudDefaults.mapValues { (node, _) -> providers.gradleProperty("heyaCloud" + node).orNull }
    val useOfficialCloud = cloudOverrides.values.none { it != null }
    for ((node, defaultOrigin) in cloudDefaults) {
        val origin = if (useOfficialCloud) defaultOrigin else cloudOverrides[node]?.trim().orEmpty()
        val escaped = origin.replace("\\", "\\\\").replace("\"", "\\\"")
        defaultConfig.buildConfigField("String", "HEYA_CLOUD_" + node, "\"" + escaped + "\"")
    }
    signingConfigs {
        getByName("debug") { storeFile = rootProject.file(".gradle-home/debug.keystore") }
        create("release") {
            storeFile = releaseKeystore
            storePassword = releasePassword
            keyAlias = "heya"
            keyPassword = releasePassword
        }
    }
    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        release {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = true; isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
dependencies {
    implementation(project(":engine")); implementation(project(":screens"))
    implementation(project(":contracts")); implementation(project(":ui-kit"))
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material)
    implementation(libs.compose.icons)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.lifecycle.viewmodel)
}
