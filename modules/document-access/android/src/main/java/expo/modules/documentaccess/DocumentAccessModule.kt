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
            // Some providers grant only part of the requested access persistably
            // (for example read but not write), or only temporary access. Retry
            // each flag separately so a partial grant can still be retained.
            if ((grantedFlags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) {
              try {
                context.contentResolver.takePersistableUriPermission(
                  uri,
                  Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
              } catch (_: SecurityException) {
                // Read access is temporary only and cannot be persisted.
              }
            }
            if ((grantedFlags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0) {
              try {
                context.contentResolver.takePersistableUriPermission(
                  uri,
                  Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
              } catch (_: SecurityException) {
                // Write access is temporary only and cannot be persisted.
              }
            }
          }
        }
        // Report only persisted grants here. Temporary grants may still work in
        // this process, but must not be mistaken for durable access after restart.
        persistedAccessMap(context, uri)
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

  private fun persistedAccessMap(context: Context, uri: Uri): Map<String, Boolean> {
    val persisted = context.contentResolver.persistedUriPermissions.filter { it.uri == uri }
    return mapOf(
      "canRead" to persisted.any { it.isReadPermission },
      "canWrite" to persisted.any { it.isWritePermission },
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
