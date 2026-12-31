package ch.duartesantos.opennutrition;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/**
 * The app's one screen: Capacitor's web view. It always starts on the bundled shell
 * (https://localhost, mobile/shell): the server picker on the first start, afterwards a short hop
 * to the saved server. Everything the person sees after that is their own openNutrition server,
 * with the native plugins reachable through window.Capacitor (src/lib/client/native.ts on the
 * server side), as in the iPhone app (ios/App/App/MainViewController.swift).
 *
 * Capacitor only loads the plugins that come from npm packages by itself; the ones that live in
 * the app are registered here.
 */
public class MainActivity extends BridgeActivity {

    private RemoteBridge remoteBridge;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(OnServerPlugin.class);
        registerPlugin(OnScanPlugin.class);
        registerPlugin(OnFilesPlugin.class);
        registerPlugin(OnHealthPlugin.class);
        registerPlugin(OnSharePlugin.class);
        // the sideloaded APK adds its updater, the Play build nothing (src/<channel>/…/Channel.java)
        Channel.registerPlugins(this);
        super.onCreate(savedInstanceState);
        if (bridge == null) return;

        // The saved server's pages get the bridge too (Capacitor alone gives it to the shell only).
        // Set before the first page commits; with no server saved yet Capacitor's own setup stays as it is.
        remoteBridge = RemoteBridge.attach(bridge);
        String saved = OnServerPlugin.savedOrigin(this);
        if (remoteBridge != null && saved != null) remoteBridge.allow(saved);

        bridge.setWebViewClient(new OnWebViewClient(bridge));

        Channel.started(this);

        // started from the home screen widget: straight to the page its button names
        openFromWidget(getIntent());
        // or with a photo shared from the gallery: to the photo page, which picks the picture up
        openShared(getIntent());

        // Back (the button or the gesture) goes back in the web view's history, and leaves the app
        // where there is nothing to go back to. The offline screen sits on top of the page that
        // failed, so going back from it would only fail again: it leaves the app as well.
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView webView = bridge.getWebView();
                    String url = webView.getUrl();
                    boolean offline = url != null && url.startsWith(bridge.getLocalUrl() + "/offline.html");
                    if (!offline && webView.canGoBack()) webView.goBack();
                    else moveTaskToBack(true);
                }
            }
        );
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        // the page asks OnUpdate.opened() whether it was the update notification (sideloaded APK)
        setIntent(intent);
        Channel.handle(this, intent);
        openFromWidget(intent);
        openShared(intent);
    }

    /**
     * A tap on the home screen widget (QuickAddWidget): open that page on the saved server, or in
     * the on-phone app. With neither chosen yet the app starts as always, on the server picker.
     * On a fresh start this replaces the shell's hop to the server's start page; the bridge for
     * the server is already in place (remoteBridge.allow above).
     */
    private void openFromWidget(android.content.Intent intent) {
        String path = QuickAddWidget.pathOf(intent);
        if (path == null || bridge == null) return;
        // once only: turning the phone or coming back to the app must not open the page again
        intent.setAction(null);
        String origin = OnServerPlugin.savedOrigin(this);
        if (origin == null && !(OnServerPlugin.isLocal(this) && OnWebViewClient.hasLocalApp(this))) return;
        open(path);
    }

    /**
     * Pictures shared to the app ("Share" in the gallery, one or several at once): kept for the
     * photo page (OnSharePlugin), which opens and reads the meal from them as if they had been
     * chosen there. Signed out, the
     * server's sign-in page comes first and leads on to the photo page.
     */
    private void openShared(android.content.Intent intent) {
        OnSharePlugin.SharedImages images = OnSharePlugin.imagesOf(intent);
        if (images == null || images.total() == 0 || bridge == null) return;
        // once only, as for the widget
        intent.setAction(null);
        if (OnServerPlugin.savedOrigin(this) == null && !(OnServerPlugin.isLocal(this) && OnWebViewClient.hasLocalApp(this))) return;
        OnSharePlugin.keep(images);
        open("/photo?shared=1");
    }

    /** Load a page of the saved server, or of the on-phone app. */
    private void open(String path) {
        String origin = OnServerPlugin.savedOrigin(this);
        String target = (origin == null ? bridge.getLocalUrl() : origin) + path;
        bridge.getWebView().post(() -> bridge.getWebView().loadUrl(target));
    }

    RemoteBridge remoteBridge() {
        return remoteBridge;
    }
}
