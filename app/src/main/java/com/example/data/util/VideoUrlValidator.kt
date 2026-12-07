package com.example.data.util

import java.net.URI

enum class VideoPlatform(val displayName: String) {
    TIKTOK("TikTok"),
    FACEBOOK("Facebook"),
    INSTAGRAM("Instagram"),
    DIRECT("Direct Video"),
    UNSUPPORTED("Unsupported"),
}

object VideoUrlValidator {

    private val tikTokHosts = setOf(
        "tiktok.com",
        "www.tiktok.com",
        "m.tiktok.com",
        "vm.tiktok.com",
        "vt.tiktok.com",
    )

    private val facebookHosts = setOf(
        "facebook.com",
        "www.facebook.com",
        "m.facebook.com",
        "web.facebook.com",
        "fb.watch",
    )

    private val instagramHosts = setOf(
        "instagram.com",
        "www.instagram.com",
        "instagr.am",
    )

    private val directVideoExtensions = listOf(".mp4", ".webm", ".mov", ".m4v")
    private val urlRegex = Regex("""https?://[^\s<>"]+""", RegexOption.IGNORE_CASE)

    /**
     * Pulls the first http/https URL from pasted or shared text (e.g. "Check this video https://...").
     */
    fun extractFirstUrl(rawText: String): String {
        val trimmed = rawText.trim()
        return urlRegex.find(trimmed)?.value ?: trimmed
    }

    fun isSafeHttpUrl(rawUrl: String): Boolean {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty() || trimmed.length > 2048) return false
        return try {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase()
            (scheme == "https" || scheme == "http") && !uri.host.isNullOrBlank()
        } catch (_: Exception) {
            false
        }
    }

    fun detectPlatform(rawUrl: String): VideoPlatform {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return VideoPlatform.UNSUPPORTED
        return try {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase() ?: return VideoPlatform.UNSUPPORTED
            if (scheme != "https" && scheme != "http") return VideoPlatform.UNSUPPORTED
            val host = uri.host?.lowercase() ?: return VideoPlatform.UNSUPPORTED
            val path = uri.path?.lowercase().orEmpty()

            when {
                host in tikTokHosts -> VideoPlatform.TIKTOK
                host in facebookHosts -> VideoPlatform.FACEBOOK
                host in instagramHosts -> VideoPlatform.INSTAGRAM
                directVideoExtensions.any { path.endsWith(it) } -> VideoPlatform.DIRECT
                else -> VideoPlatform.UNSUPPORTED
            }
        } catch (_: Exception) {
            VideoPlatform.UNSUPPORTED
        }
    }

    fun normalizeServerBaseUrl(rawInput: String): String? {
        val trimmed = rawInput.trim().trimEnd('/')
        if (trimmed.isEmpty() || trimmed.length > 512) return null
        return try {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase()
            if ((scheme == "https" || scheme == "http") && !uri.host.isNullOrBlank()) {
                trimmed
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    fun sanitizeFileName(rawTitle: String, ext: String = "mp4"): String {
        val safeBase = rawTitle
            .replace(Regex("""[^a-zA-Z0-9 _-]"""), "")
            .trim()
            .replace(Regex("""\s+"""), "_")
            .take(60)
            .ifBlank { "clipfetch_video" }
        val safeExt = ext.lowercase().filter { it.isLetterOrDigit() }.ifBlank { "mp4" }
        return "${safeBase}_${System.currentTimeMillis() / 1000}.$safeExt"
    }
}
