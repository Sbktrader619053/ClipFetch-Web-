package com.example.data.download

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import com.example.data.util.VideoUrlValidator

class AndroidVideoDownloadManager(
    private val context: Context,
) {
    /**
     * Enqueues a video download into the device's standard Downloads folder using
     * Android's system DownloadManager (zero broad storage permissions required).
     */
    fun enqueueDownload(
        videoUrl: String,
        title: String,
        ext: String = "mp4",
    ): Result<Long> {
        if (!VideoUrlValidator.isSafeHttpUrl(videoUrl)) {
            return Result.failure(IllegalArgumentException("Invalid download URL."))
        }

        return runCatching {
            val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val fileName = VideoUrlValidator.sanitizeFileName(title, ext)
            val request = DownloadManager.Request(Uri.parse(videoUrl))
                .setTitle(title.ifBlank { fileName })
                .setDescription("Downloading via ClipFetch")
                .setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED,
                )
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                .setAllowedOverMetered(true)
                .setAllowedOverRoaming(true)

            manager.enqueue(request)
        }
    }

    /**
     * Opens a validated http/https video link in the user's browser or media app.
     */
    fun openInBrowser(videoUrl: String): Result<Unit> {
        if (!VideoUrlValidator.isSafeHttpUrl(videoUrl)) {
            return Result.failure(IllegalArgumentException("Invalid video link."))
        }
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(videoUrl)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }
    }
}
