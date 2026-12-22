package ch.duartesantos.opennutrition;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

/**
 * The home screen widget: three buttons that open the app straight on the page for logging
 * (search, barcode scanner, meal photo). It shows no diary data, so it needs no network, no
 * sign-in of its own and no background work: a tap starts MainActivity with the page to open,
 * and the page itself is the server's (or the on-phone app's), as everywhere else in the app.
 */
public class QuickAddWidget extends AppWidgetProvider {

    /** MainActivity opens the page named in EXTRA_PATH when it is started with this action. */
    static final String ACTION_OPEN = "ch.duartesantos.opennutrition.action.OPEN";
    static final String EXTRA_PATH = "path";

    /** The only pages a start from outside may open; anything else is ignored. */
    private static final String[] PATHS = { "/add", "/scan", "/photo" };

    /** The page an intent asks for, or null: only one of PATHS, never an address from outside. */
    static String pathOf(Intent intent) {
        if (intent == null || !ACTION_OPEN.equals(intent.getAction())) return null;
        String path = intent.getStringExtra(EXTRA_PATH);
        for (String p : PATHS) if (p.equals(path)) return p;
        return null;
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_quick_add);
            views.setOnClickPendingIntent(R.id.widget_search, open(context, "/add"));
            views.setOnClickPendingIntent(R.id.widget_scan, open(context, "/scan"));
            views.setOnClickPendingIntent(R.id.widget_photo, open(context, "/photo"));
            manager.updateAppWidget(id, views);
        }
    }

    private static PendingIntent open(Context context, String path) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction(ACTION_OPEN);
        // the data makes the three intents different ones (extras alone do not), so each button
        // keeps its own PendingIntent
        intent.setData(Uri.parse("opennutrition-widget:" + path));
        intent.putExtra(EXTRA_PATH, path);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
