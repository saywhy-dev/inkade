const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const WIDGET_PROVIDER_NAME = ".InkadeTodayWidgetProvider";
const WIDGET_ACTION_RECEIVER_NAME = ".InkadeWidgetActionReceiver";
const WIDGET_PREFS_NAME = "inkade_widget_snapshot";
const WIDGET_SNAPSHOT_KEY = "snapshot_json";
const WIDGET_ACTION_TOGGLE = "app.inkade.mobile.ACTION_WIDGET_TOGGLE_TASK";

function buildWidgetInfoXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="250dp"
    android:minHeight="110dp"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/inkade_today_widget"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen|keyguard" />
`;
}

function buildWidgetLayoutXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/inkade_widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical"
    android:padding="12dp"
    android:background="@android:color/background_light">
    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:orientation="horizontal"
        android:gravity="center_vertical">
        <TextView
            android:id="@+id/inkade_widget_workspace"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Inkade"
            android:textSize="14sp"
            android:textStyle="bold"
            android:maxLines="1"
            android:ellipsize="end" />
        <TextView
            android:id="@+id/inkade_widget_quick_capture"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:paddingHorizontal="8dp"
            android:paddingVertical="4dp"
            android:text="+"
            android:textSize="18sp"
            android:textStyle="bold" />
    </LinearLayout>
    <TextView
        android:id="@+id/inkade_widget_summary"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="4dp"
        android:textSize="12sp"
        android:maxLines="2"
        android:ellipsize="end" />
    <LinearLayout
        android:id="@+id/inkade_widget_task_list"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="6dp"
        android:orientation="vertical">
        <TextView android:id="@+id/inkade_widget_task_0" android:layout_width="match_parent" android:layout_height="wrap_content" android:maxLines="1" android:ellipsize="end" android:visibility="gone" android:paddingVertical="2dp" android:textSize="13sp" />
        <TextView android:id="@+id/inkade_widget_task_1" android:layout_width="match_parent" android:layout_height="wrap_content" android:maxLines="1" android:ellipsize="end" android:visibility="gone" android:paddingVertical="2dp" android:textSize="13sp" />
        <TextView android:id="@+id/inkade_widget_task_2" android:layout_width="match_parent" android:layout_height="wrap_content" android:maxLines="1" android:ellipsize="end" android:visibility="gone" android:paddingVertical="2dp" android:textSize="13sp" />
        <TextView android:id="@+id/inkade_widget_task_3" android:layout_width="match_parent" android:layout_height="wrap_content" android:maxLines="1" android:ellipsize="end" android:visibility="gone" android:paddingVertical="2dp" android:textSize="13sp" />
        <TextView android:id="@+id/inkade_widget_task_4" android:layout_width="match_parent" android:layout_height="wrap_content" android:maxLines="1" android:ellipsize="end" android:visibility="gone" android:paddingVertical="2dp" android:textSize="13sp" />
    </LinearLayout>
</LinearLayout>
`;
}

function buildWidgetProviderKotlin(packageName = "app.inkade.mobile") {
  return `// @generated inkade-android-app-widget
package ${packageName}

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

class InkadeTodayWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    for (widgetId in appWidgetIds) {
      val options = appWidgetManager.getAppWidgetOptions(widgetId)
      updateWidget(context, appWidgetManager, widgetId, options)
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle
  ) {
    updateWidget(context, appWidgetManager, appWidgetId, newOptions)
  }

  companion object {
    private val TOGGLE_PROOF_REGEX = Regex("^[0-9a-f]{32}$")
    private val TASK_VIEW_IDS = intArrayOf(
      R.id.inkade_widget_task_0,
      R.id.inkade_widget_task_1,
      R.id.inkade_widget_task_2,
      R.id.inkade_widget_task_3,
      R.id.inkade_widget_task_4
    )

    fun updateWidget(
      context: Context,
      manager: AppWidgetManager,
      widgetId: Int,
      options: Bundle?
    ) {
      val views = RemoteViews(context.packageName, R.layout.inkade_today_widget)
      val prefs = context.getSharedPreferences("${WIDGET_PREFS_NAME}", Context.MODE_PRIVATE)
      val rawSnapshot = prefs.getString("${WIDGET_SNAPSHOT_KEY}", null)
      val isKeyguard = options?.getInt(
        AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY,
        AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN
      ) == AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD

      val captureIntent = Intent(Intent.ACTION_VIEW, Uri.parse("inkade://capture")).apply {
        setClass(context, MainActivity::class.java)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val capturePi = PendingIntent.getActivity(
        context,
        widgetId,
        captureIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      views.setOnClickPendingIntent(R.id.inkade_widget_quick_capture, capturePi)

      for (id in TASK_VIEW_IDS) {
        views.setViewVisibility(id, View.GONE)
      }

      if (rawSnapshot.isNullOrBlank()) {
        views.setTextViewText(R.id.inkade_widget_workspace, "Inkade")
        views.setTextViewText(R.id.inkade_widget_summary, "")
        manager.updateAppWidget(widgetId, views)
        return
      }

      val snapshot = runCatching { JSONObject(rawSnapshot) }.getOrNull()
      if (snapshot == null) {
        views.setTextViewText(R.id.inkade_widget_workspace, "Inkade")
        views.setTextViewText(R.id.inkade_widget_summary, "")
        manager.updateAppWidget(widgetId, views)
        return
      }

      val workspaceId = snapshot.optString("workspaceId", "")
      val workspaceName = snapshot.optString("workspaceName", "Inkade").ifBlank { "Inkade" }
      val lockscreenRedacted = snapshot.optBoolean("lockscreenRedacted", false)
      val taskCount = snapshot.optInt("taskCount", 0)
      val completedCount = snapshot.optInt("completedCount", 0)
      val hideTitles = lockscreenRedacted || isKeyguard

      views.setTextViewText(R.id.inkade_widget_workspace, if (hideTitles) "Inkade" else workspaceName)
      if (hideTitles) {
        val remaining = (taskCount - completedCount).coerceAtLeast(0)
        views.setTextViewText(R.id.inkade_widget_summary, "$remaining / $taskCount")
        manager.updateAppWidget(widgetId, views)
        return
      }

      views.setTextViewText(R.id.inkade_widget_summary, "$completedCount / $taskCount")
      val tasks = snapshot.optJSONArray("tasks")
      val maxRows = minOf(TASK_VIEW_IDS.size, tasks?.length() ?: 0)
      for (i in 0 until maxRows) {
        val task = tasks?.optJSONObject(i) ?: continue
        val taskId = task.optString("taskId", "")
        val title = task.optString("title", "")
        val completed = task.optBoolean("completed", false)
        val slot = task.optString("scheduledSlot", "")
        if (taskId.isBlank() || title.isBlank()) continue
        val prefix = if (completed) "[x]" else "[ ]"
        val label = if (slot.isNotBlank()) "$prefix $title ($slot)" else "$prefix $title"
        views.setTextViewText(TASK_VIEW_IDS[i], label)
        views.setViewVisibility(TASK_VIEW_IDS[i], View.VISIBLE)

        val toggleProof = task.optString("toggleProof", "").trim()
        if (toggleProof.isNotEmpty() && TOGGLE_PROOF_REGEX.matches(toggleProof)) {
          val expectedCompleted = !completed
          val toggleUri = Uri.Builder()
            .scheme("inkade")
            .authority("widget-action")
            .appendQueryParameter("action", "toggle-task")
            .appendQueryParameter("taskId", taskId)
            .appendQueryParameter("expectedCompleted", if (expectedCompleted) "true" else "false")
            .appendQueryParameter("workspaceId", workspaceId)
            .appendQueryParameter("proof", toggleProof)
            .build()
          val launchIntent = Intent(Intent.ACTION_VIEW, toggleUri).apply {
            setClass(context, MainActivity::class.java)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
          }
          val pi = PendingIntent.getActivity(
            context,
            widgetId * 10 + i + 1,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
          )
          views.setOnClickPendingIntent(TASK_VIEW_IDS[i], pi)
        } else {
          views.setOnClickPendingIntent(TASK_VIEW_IDS[i], null)
        }
      }
      manager.updateAppWidget(widgetId, views)
    }
  }
}
`;
}

function buildWidgetActionReceiverKotlin(packageName = "app.inkade.mobile") {
  return `// @generated inkade-android-widget-action-receiver
package ${packageName}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri

class InkadeWidgetActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != "${WIDGET_ACTION_TOGGLE}") return
    val taskId = intent.getStringExtra("taskId")?.trim().orEmpty()
    val workspaceId = intent.getStringExtra("workspaceId")?.trim().orEmpty()
    val proof = intent.getStringExtra("proof")?.trim().orEmpty()
    if (
      taskId.isEmpty() ||
      workspaceId.isEmpty() ||
      !Regex("^[0-9a-f]{32}$").matches(proof) ||
      !intent.hasExtra("expectedCompleted")
    ) return
    val expectedCompleted = intent.getBooleanExtra("expectedCompleted", true)

    val uri = Uri.Builder()
      .scheme("inkade")
      .authority("widget-action")
      .appendQueryParameter("action", "toggle-task")
      .appendQueryParameter("taskId", taskId)
      .appendQueryParameter("expectedCompleted", if (expectedCompleted) "true" else "false")
      .appendQueryParameter("workspaceId", workspaceId)
      .appendQueryParameter("proof", proof)
      .build()

    val launchIntent = Intent(Intent.ACTION_VIEW, uri).apply {
      setClass(context, MainActivity::class.java)
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    context.startActivity(launchIntent)
  }
}
`;
}

function applyAndroidWidgetManifest(androidManifest) {
  if (!androidManifest || !androidManifest.manifest) {
    throw new Error(
      "[with-android-app-widget] Missing required AndroidManifest.xml root <manifest> node.",
    );
  }
  const applications = androidManifest.manifest.application;
  if (!Array.isArray(applications) || applications.length === 0 || !applications[0]) {
    throw new Error(
      "[with-android-app-widget] Missing required AndroidManifest.xml <application> node.",
    );
  }
  const app = applications[0];
  if (!Array.isArray(app.receiver)) {
    app.receiver = [];
  }

  const hasProvider = app.receiver.some((r) => r?.$?.["android:name"] === WIDGET_PROVIDER_NAME);
  if (!hasProvider) {
    app.receiver.push({
      $: {
        "android:name": WIDGET_PROVIDER_NAME,
        "android:exported": "true",
      },
      "intent-filter": [
        {
          action: [{ $: { "android:name": "android.appwidget.action.APPWIDGET_UPDATE" } }],
        },
      ],
      "meta-data": [
        {
          $: {
            "android:name": "android.appwidget.provider",
            "android:resource": "@xml/inkade_today_widget_info",
          },
        },
      ],
    });
  }

  const hasActionReceiver = app.receiver.some(
    (r) => r?.$?.["android:name"] === WIDGET_ACTION_RECEIVER_NAME,
  );
  if (!hasActionReceiver) {
    app.receiver.push({
      $: {
        "android:name": WIDGET_ACTION_RECEIVER_NAME,
        "android:exported": "false",
      },
    });
  }

  return androidManifest;
}

function writeFileIdempotent(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) {
    return;
  }
  fs.writeFileSync(filePath, content, "utf8");
}

function withAndroidAppWidget(config) {
  let nextConfig = withAndroidManifest(config, (mod) => {
    mod.modResults = applyAndroidWidgetManifest(mod.modResults);
    return mod;
  });

  nextConfig = withDangerousMod(nextConfig, [
    "android",
    (mod) => {
      const packageName = mod.android?.package || "app.inkade.mobile";
      const packagePath = packageName.replace(/\./g, "/");
      const mainRoot = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main");
      writeFileIdempotent(
        path.join(mainRoot, "res", "xml", "inkade_today_widget_info.xml"),
        buildWidgetInfoXml(),
      );
      writeFileIdempotent(
        path.join(mainRoot, "res", "layout", "inkade_today_widget.xml"),
        buildWidgetLayoutXml(),
      );
      writeFileIdempotent(
        path.join(mainRoot, "java", packagePath, "InkadeTodayWidgetProvider.kt"),
        buildWidgetProviderKotlin(packageName),
      );
      writeFileIdempotent(
        path.join(mainRoot, "java", packagePath, "InkadeWidgetActionReceiver.kt"),
        buildWidgetActionReceiverKotlin(packageName),
      );
      return mod;
    },
  ]);

  return nextConfig;
}

module.exports = withAndroidAppWidget;
module.exports.WIDGET_PROVIDER_NAME = WIDGET_PROVIDER_NAME;
module.exports.WIDGET_ACTION_RECEIVER_NAME = WIDGET_ACTION_RECEIVER_NAME;
module.exports.WIDGET_PREFS_NAME = WIDGET_PREFS_NAME;
module.exports.WIDGET_ACTION_TOGGLE = WIDGET_ACTION_TOGGLE;
module.exports.buildWidgetInfoXml = buildWidgetInfoXml;
module.exports.buildWidgetLayoutXml = buildWidgetLayoutXml;
module.exports.buildWidgetProviderKotlin = buildWidgetProviderKotlin;
module.exports.buildWidgetActionReceiverKotlin = buildWidgetActionReceiverKotlin;
module.exports.applyAndroidWidgetManifest = applyAndroidWidgetManifest;
