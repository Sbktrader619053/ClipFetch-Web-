package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.data.util.VideoPlatform
import com.example.ui.ServerHealthState
import com.example.ui.theme.DirectVideoAccent
import com.example.ui.theme.ElectricCyan
import com.example.ui.theme.FacebookAccent
import com.example.ui.theme.InstagramAccent
import com.example.ui.theme.MidnightBg
import com.example.ui.theme.SuccessGreen
import com.example.ui.theme.TikTokAccent
import com.example.ui.theme.VibrantCoral

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HeroHeader(
    detectedPlatform: VideoPlatform,
    serverHealth: ServerHealthState,
    onOpenServerSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(228.dp),
    ) {
        Image(
            painter = painterResource(id = R.drawable.img_hero_studio_1796655229790),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )

        // Smooth studio gradient fade into the app background
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            MidnightBg.copy(alpha = 0.55f),
                            MidnightBg.copy(alpha = 0.72f),
                            MidnightBg,
                        ),
                    ),
                ),
        )

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .padding(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.9f),
                        border = BorderStroke(1.dp, ElectricCyan.copy(alpha = 0.45f)),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.DownloadForOffline,
                            contentDescription = null,
                            tint = ElectricCyan,
                            modifier = Modifier
                                .padding(8.dp)
                                .size(22.dp),
                        )
                    }
                    Text(
                        text = stringResource(R.string.app_name),
                        style = MaterialTheme.typography.headlineMedium,
                        color = MaterialTheme.colorScheme.onBackground,
                    )
                }

                ServerStatusChip(
                    serverHealth = serverHealth,
                    onClick = onOpenServerSettings,
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = stringResource(R.string.app_tagline),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    PlatformPill(
                        label = "TikTok",
                        accent = TikTokAccent,
                        isActive = detectedPlatform == VideoPlatform.TIKTOK,
                    )
                    PlatformPill(
                        label = "Facebook",
                        accent = FacebookAccent,
                        isActive = detectedPlatform == VideoPlatform.FACEBOOK,
                    )
                    PlatformPill(
                        label = "Instagram",
                        accent = InstagramAccent,
                        isActive = detectedPlatform == VideoPlatform.INSTAGRAM,
                    )
                    PlatformPill(
                        label = "Direct MP4",
                        accent = DirectVideoAccent,
                        isActive = detectedPlatform == VideoPlatform.DIRECT,
                    )
                }
            }
        }
    }
}

@Composable
private fun ServerStatusChip(
    serverHealth: ServerHealthState,
    onClick: () -> Unit,
) {
    val dotColor = when (serverHealth) {
        is ServerHealthState.Connected -> if (serverHealth.ytDlpAvailable) SuccessGreen else VibrantCoral
        is ServerHealthState.Unreachable -> MaterialTheme.colorScheme.error
        ServerHealthState.Checking -> ElectricCyan
        ServerHealthState.Unknown -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val label = when (serverHealth) {
        is ServerHealthState.Connected -> if (serverHealth.ytDlpAvailable) "Node.js Live" else "No yt-dlp"
        is ServerHealthState.Unreachable -> "Server Offline"
        ServerHealthState.Checking -> "Checking…"
        ServerHealthState.Unknown -> "Backend"
    }

    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.88f),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = Modifier.testTag("backend_settings_button"),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(dotColor),
            )
            Icon(
                imageVector = Icons.Rounded.Dns,
                contentDescription = "Configure Node.js Backend",
                tint = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.size(16.dp),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}

@Composable
private fun PlatformPill(
    label: String,
    accent: Color,
    isActive: Boolean,
) {
    val bgColor = if (isActive) accent.copy(alpha = 0.22f) else MaterialTheme.colorScheme.surface.copy(alpha = 0.72f)
    val borderColor = if (isActive) accent else MaterialTheme.colorScheme.outline.copy(alpha = 0.75f)
    val textColor = if (isActive) accent else MaterialTheme.colorScheme.onSurfaceVariant

    Surface(
        shape = RoundedCornerShape(999.dp),
        color = bgColor,
        border = BorderStroke(1.dp, borderColor),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(if (isActive) accent else accent.copy(alpha = 0.55f)),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = textColor,
            )
        }
    }
}
