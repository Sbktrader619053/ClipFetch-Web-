package com.example.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

private val ClipFetchDarkColorScheme = darkColorScheme(
    primary = ElectricCyan,
    onPrimary = Color(0xFF04131C),
    primaryContainer = ElectricCyanDark,
    onPrimaryContainer = ElectricCyanLight,
    secondary = VibrantCoral,
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = VibrantCoralDark,
    onSecondaryContainer = VibrantCoralSoft,
    tertiary = DirectVideoAccent,
    onTertiary = Color(0xFF032319),
    background = MidnightBg,
    onBackground = TextPrimary,
    surface = MidnightSurface,
    onSurface = TextPrimary,
    surfaceVariant = MidnightSurfaceVariant,
    onSurfaceVariant = TextSecondary,
    surfaceContainerHigh = MidnightSurfaceHigh,
    outline = MidnightBorder,
    outlineVariant = MidnightSurfaceHigh,
    error = ErrorRed,
    onError = Color(0xFF3B0909),
    errorContainer = ErrorContainerDark,
    onErrorContainer = ErrorRed,
)

private val ClipFetchShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

@Composable
fun ClipFetchTheme(
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = ClipFetchDarkColorScheme,
        typography = ClipFetchTypography,
        shapes = ClipFetchShapes,
        content = content,
    )
}
