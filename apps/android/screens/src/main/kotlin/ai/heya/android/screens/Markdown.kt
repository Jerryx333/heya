package ai.heya.android.screens

import ai.heya.android.uikit.GeistMono
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp

/** Deliberately small subset: no HTML, images, executable URLs or automatic URL fetching. */
@Composable
internal fun Markdown(source: String) {
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val lines = source.lines()
            var index = 0
            while (index < lines.size) {
                val line = lines[index]
                when {
                    line.startsWith("```") -> {
                        val block = mutableListOf<String>(); index++
                        while (index < lines.size && !lines[index].startsWith("```")) { block += lines[index]; index++ }
                        if (index < lines.size) index++
                        Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = MaterialTheme.shapes.small) {
                            Text(block.joinToString("\n"), Modifier.fillMaxWidth().padding(12.dp), fontFamily = GeistMono, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    line.isBlank() -> index++
                    else -> {
                        val paragraph = mutableListOf(line); index++
                        // List rows retain their textual marker, and are never rendered as interactive icons.
                        val list = Regex("^\\s*(?:[-*+] |\\d+[.)] ).*")
                        if (!list.matches(line)) while (index < lines.size && lines[index].isNotBlank() && !lines[index].startsWith("```") && !list.matches(lines[index])) {
                            paragraph += lines[index]; index++
                        }
                        Text(inlineMarkdown(paragraph.joinToString("\n")), style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        }
    }
}

internal fun inlineMarkdown(source: String): AnnotatedString = buildAnnotatedString {
    val pattern = Regex("\\*\\*(.+?)\\*\\*|`([^`]+)`|\\[([^]]+)]\\(([^)]+)\\)")
    var cursor = 0
    for (match in pattern.findAll(source)) {
        append(source.substring(cursor, match.range.first))
        when {
            match.groups[1] != null -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(match.groupValues[1]) }
            match.groups[2] != null -> withStyle(SpanStyle(fontFamily = GeistMono)) { append(match.groupValues[2]) }
            else -> {
                val url = match.groupValues[4]
                if (url.startsWith("https://") || url.startsWith("http://")) {
                    withLink(LinkAnnotation.Url(url, TextLinkStyles(style = SpanStyle(textDecoration = TextDecoration.Underline)))) { append(match.groupValues[3]) }
                } else append(match.groupValues[3])
            }
        }
        cursor = match.range.last + 1
    }
    append(source.substring(cursor))
}
