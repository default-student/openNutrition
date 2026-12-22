package ch.duartesantos.opennutrition;

import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/**
 * A photo shared to the app from the gallery or any other app ("Share" → openNutrition): Android
 * starts MainActivity with ACTION_SEND and the image, MainActivity keeps it here and opens the
 * photo page, and that page asks for it once (src/app/(app)/photo/page.tsx).
 *
 * take(): { data, mime } with the picture as a JPEG in base64, at most 1600 px on its longer side
 * and turned the way it was taken, or {} when nothing is waiting. The picture is handed over once.
 * It is read only when the page asks, and nothing of it is kept on the phone.
 */
@CapacitorPlugin(name = "OnShare")
public class OnSharePlugin extends Plugin {

    private static final int MAX_SIDE = 1600;

    /** The picture that was shared and not yet picked up by the page. */
    private static Uri pending;

    /**
     * The image of a share intent, or null: one picture, sent to the app just now. Not the intent
     * Android replays when the app comes back from the list of recent apps.
     */
    static Uri imageOf(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        String type = intent.getType();
        if (type == null || !type.startsWith("image/")) return null;
        Uri uri = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : legacyStream(intent);
        // a picture another app hands over, never a file path into this app's own storage
        return uri != null && "content".equals(uri.getScheme()) ? uri : null;
    }

    @SuppressWarnings("deprecation")
    private static Uri legacyStream(Intent intent) {
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    static synchronized void keep(Uri uri) {
        pending = uri;
    }

    private static synchronized Uri takePending() {
        Uri uri = pending;
        pending = null;
        return uri;
    }

    @PluginMethod
    public void take(PluginCall call) {
        Uri uri = takePending();
        if (uri == null) {
            call.resolve(new JSObject());
            return;
        }
        try {
            Bitmap bitmap = Build.VERSION.SDK_INT >= 28 ? decode(uri) : decodeLegacy(uri);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out);
            bitmap.recycle();
            call.resolve(new JSObject().put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)).put("mime", "image/jpeg"));
        } catch (Exception | OutOfMemoryError e) {
            call.reject("The shared picture could not be read", "failed");
        }
    }

    /** Android 9 and up: every format the phone knows (HEIC too), already turned upright. */
    @androidx.annotation.RequiresApi(28)
    private Bitmap decode(Uri uri) throws java.io.IOException {
        ImageDecoder.Source source = ImageDecoder.createSource(getContext().getContentResolver(), uri);
        return ImageDecoder.decodeBitmap(source, (decoder, info, src) -> {
            // software memory: a hardware bitmap cannot be compressed on every device
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            int longer = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
            if (longer > MAX_SIDE) {
                float scale = (float) MAX_SIDE / longer;
                decoder.setTargetSize(Math.max(1, Math.round(info.getSize().getWidth() * scale)), Math.max(1, Math.round(info.getSize().getHeight() * scale)));
            }
        });
    }

    /** Android 7 and 8: sampled down while reading, then turned by what the camera wrote into the file. */
    private Bitmap decodeLegacy(Uri uri) throws java.io.IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(in, null, bounds);
        }
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (options.inSampleSize * 2) >= MAX_SIDE) options.inSampleSize *= 2;
        Bitmap bitmap;
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            bitmap = BitmapFactory.decodeStream(in, null, options);
        }
        if (bitmap == null) throw new java.io.IOException("not a picture");
        int degrees = 0;
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in != null) {
                int o = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                degrees = o == ExifInterface.ORIENTATION_ROTATE_90 ? 90 : o == ExifInterface.ORIENTATION_ROTATE_180 ? 180 : o == ExifInterface.ORIENTATION_ROTATE_270 ? 270 : 0;
            }
        }
        float scale = Math.min(1f, (float) MAX_SIDE / Math.max(bitmap.getWidth(), bitmap.getHeight()));
        if (degrees == 0 && scale == 1f) return bitmap;
        Matrix m = new Matrix();
        m.postScale(scale, scale);
        m.postRotate(degrees);
        Bitmap turned = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), m, true);
        if (turned != bitmap) bitmap.recycle();
        return turned;
    }
}
