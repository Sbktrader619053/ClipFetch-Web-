package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.util.VideoPlatform
import com.example.data.util.VideoUrlValidator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExampleRobolectricTest {

    @Test
    fun `read app name from context`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val appName = context.getString(R.string.app_name)
        assertEquals("ClipFetch", appName)
    }

    @Test
    fun `detect supported platforms and reject unsafe schemes`() {
        assertEquals(
            VideoPlatform.TIKTOK,
            VideoUrlValidator.detectPlatform("https://www.tiktok.com/@creator/video/12345"),
        )
        assertEquals(
            VideoPlatform.FACEBOOK,
            VideoUrlValidator.detectPlatform("https://fb.watch/abc123/"),
        )
        assertEquals(
            VideoPlatform.INSTAGRAM,
            VideoUrlValidator.detectPlatform("https://www.instagram.com/reel/xyz987/"),
        )
        assertEquals(
            VideoPlatform.DIRECT,
            VideoUrlValidator.detectPlatform("https://cdn.example.com/clip.mp4"),
        )
        assertFalse(VideoUrlValidator.isSafeHttpUrl("javascript:alert(1)"))
        assertFalse(VideoUrlValidator.isSafeHttpUrl("file:///etc/passwd"))
        assertTrue(VideoUrlValidator.isSafeHttpUrl("https://www.tiktok.com/@user/video/1"))
    }
}
