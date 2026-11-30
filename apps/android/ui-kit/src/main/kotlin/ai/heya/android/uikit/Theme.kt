package ai.heya.android.uikit

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val Geist = FontFamily(Font(R.font.geist_regular), Font(R.font.geist_medium, FontWeight.Medium), Font(R.font.geist_semibold, FontWeight.SemiBold))
val GeistMono = FontFamily(Font(R.font.geistmono_regular), Font(R.font.geistmono_medium, FontWeight.Medium))

/** Exact Warm palette from iPhone Theme.swift; secondary text retains >= 4.5:1 contrast. */
@Composable
fun HeyaTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val colors = if (dark) darkColorScheme(
        primary = Color(0xFFDF7A55), onPrimary = Color(0xFF1A1512),
        background = Color(0xFF1A1512), onBackground = Color(0xFFECE3D9),
        surface = Color(0xFF231D19), onSurface = Color(0xFFECE3D9),
        surfaceVariant = Color(0xFF2C2520), onSurfaceVariant = Color(0xFFB3A497),
        secondary = Color(0xFFB3A497), onSecondary = Color(0xFF1A1512),
        outline = Color(0xFFA09184), outlineVariant = Color(0x33FFEBD7), error = Color(0xFFD9826E)
    ) else lightColorScheme(
        primary = Color(0xFFBA4A2A), onPrimary = Color(0xFFFFFAF4),
        background = Color(0xFFFAF6F0), onBackground = Color(0xFF2B2420),
        surface = Color(0xFFFFFDF9), onSurface = Color(0xFF2B2420),
        surfaceVariant = Color(0xFFF3ECE3), onSurfaceVariant = Color(0xFF6B5E53),
        secondary = Color(0xFF6B5E53), onSecondary = Color(0xFFFAF6F0),
        outline = Color(0xFF6F6256), outlineVariant = Color(0x336E5032), error = Color(0xFFA33F2B)
    )
    fun style(size: Int, weight: FontWeight = FontWeight.Normal) = TextStyle(fontFamily = Geist, fontSize = size.sp, lineHeight = (size * 1.45).sp, fontWeight = weight)
    MaterialTheme(colorScheme = colors, typography = Typography(
        headlineLarge = style(30, FontWeight.SemiBold), headlineSmall = style(24, FontWeight.SemiBold),
        titleLarge = style(20, FontWeight.SemiBold), titleMedium = style(17, FontWeight.SemiBold),
        bodyLarge = style(16), bodyMedium = style(15), bodySmall = style(13),
        labelLarge = style(15, FontWeight.Medium), labelMedium = style(13, FontWeight.Medium), labelSmall = style(12)
    ), shapes = Shapes(small = RoundedCornerShape(8.dp), medium = RoundedCornerShape(12.dp), large = RoundedCornerShape(16.dp)), content = content)
}

@Composable
fun HeyaButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, busy: Boolean = false, primary: Boolean = false) {
    val body: @Composable RowScope.() -> Unit = {
        if (busy) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = LocalContentColor.current); Spacer(Modifier.width(8.dp)) }
        Text(text)
    }
    val size = modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
    if (primary) Button(onClick, size, enabled && !busy, shape = MaterialTheme.shapes.medium, content = body)
    else OutlinedButton(onClick, size, enabled && !busy, shape = MaterialTheme.shapes.medium,
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface), content = body)
}

@Composable
fun HeyaCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
}
