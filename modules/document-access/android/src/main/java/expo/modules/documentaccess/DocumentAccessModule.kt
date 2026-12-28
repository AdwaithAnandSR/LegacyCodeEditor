package expo.modules.documentaccess

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DocumentAccessModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DocumentAccess")

    Function("persistUriPermission") { uriString: String ->
      val context = appContext.reactContext
      if (context == null) {
        mapOf("canRead" to false, "canWrite" to false)
      } else {
        val uri = Uri.parse(uriString)
        val grantedFlags = permissionFlags(context, uri)
        if (grantedFlags != 0) {
          try {
            context.contentResolver.takePersistableUriPermission(uri, grantedFlags)
          } catch (_: SecurityException) {
            // Some providers only grant temporary access and cannot persist it.
          }
        }
        accessMap(context, uri)
      }
    }

    Function("getUriAccess") { uriString: String ->
      val context = appContext.reactContext
      if (context == null) {
        mapOf("canRead" to false, "canWrite" to false)
      } else {
        accessMap(context, Uri.parse(uriString))
      }
    }

    Function("releaseUriPermission") { uriString: String ->
      val context = appContext.reactContext
      if (context != null) {
        val uri = Uri.parse(uriString)
        val persisted = context.contentResolver.persistedUriPermissions
          .firstOrNull { it.uri == uri }
        if (persisted != null) {
          var flags = 0
          if (persisted.isReadPermission) {
            flags = flags or Intent.FLAG_GRANT_READ_URI_PERMISSION
          }
          if (persisted.isWritePermission) {
            flags = flags or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
          }
          if (flags != 0) {
            try {
              context.contentResolver.releasePersistableUriPermission(uri, flags)
            } catch (_: SecurityException) {
              // Permission was already released.
            }
          }
        }
      }
    }
  }

  private fun permissionFlags(context: Context, uri: Uri): Int {
    var flags = 0
    if (hasPermission(context, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)) {
      flags = flags or Intent.FLAG_GRANT_READ_URI_PERMISSION
    }
    if (hasPermission(context, uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) {
      flags = flags or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    }
    return flags
  }

  private fun accessMap(context: Context, uri: Uri): Map<String, Boolean> {
    return mapOf(
      "canRead" to hasPermission(context, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION),
      "canWrite" to hasPermission(context, uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION),
    )
  }

  private fun hasPermission(context: Context, uri: Uri, flag: Int): Boolean {
    val granted = context.checkUriPermission(uri, Process.myPid(), Process.myUid(), flag)
    if (granted == PackageManager.PERMISSION_GRANTED) {
      return true
    }
    return context.contentResolver.persistedUriPermissions.any { permission ->
      permission.uri == uri &&
        if (flag == Intent.FLAG_GRANT_WRITE_URI_PERMISSION) {
          permission.isWritePermission
        } else {
          permission.isReadPermission
        }
    }
  }
}
