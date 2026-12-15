package expo.modules.tantivy

import android.net.Uri
import expo.modules.kotlin.AppContext
import java.io.File

object IndexPaths {
  /**
   * A relative path lives under noBackupFilesDir/expo-tantivy, which Auto Backup skips because an
   * index can be rebuilt from the app's data. An absolute path or a file:// URL is used as given.
   */
  fun resolve(appContext: AppContext, path: String): String {
    if (path.startsWith("file://")) {
      return Uri.parse(path).path ?: throw TantivyErrors.invalidPath(path)
    }
    if (path.startsWith("/")) return path
    val parts = path.split("/").filter { it.isNotEmpty() }
    if (parts.isEmpty() || parts.contains("..")) throw TantivyErrors.invalidPath(path)
    val context = appContext.reactContext ?: throw TantivyErrors.invalidPath(path)
    var dir = File(context.noBackupFilesDir, "expo-tantivy")
    for (part in parts) dir = File(dir, part)
    return dir.absolutePath
  }
}
