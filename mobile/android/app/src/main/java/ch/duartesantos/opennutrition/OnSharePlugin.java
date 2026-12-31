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
import com.getcapacitor.JSArray;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * Photos shared to the app from the gallery or any other app ("Share" → openNutrition): Android
 * starts MainActivity with ACTION_SEND (one picture) or ACTION_SEND_MULTIPLE (several, taken as
 * photos of one meal), MainActivity keeps them here and opens the photo page, and that page asks
 * for them once (src/app/(app)/photo/page.tsx).
 *
 * take(): { images: [{ data, mime }], total, data, mime } with each picture as a JPEG in base64, at most
 * 1600 px on its longer side and turned the way it was taken, or {} when nothing is waiting.
 * `data` and `mime` are the first picture, for a server whose page knows only one. At most
 * MAX_IMAGES are taken, the rest of a larger share is left out. The pictures are handed over
 * once. They are read only when the page asks, and nothing of them is kept on the phone.
 */
@CapacitorPlugin(name = "OnShare")
public class OnSharePlugin extends Plugin {

    private static final int MAX_SIDE = 1600;

    /** As many photos as one analysis takes (MAX_PHOTOS in src/modules/ai/schema.ts). */
    private static final int MAX_IMAGES = 6;

    /** The pictures that were shared and not yet picked up by the page. */
    record SharedImages(List<Uri> uris, int total) {}
    private static SharedImages pending;

    /**
     * The images of a share intent, or none: pictures sent to the app just now, one or several
     * at once. Not the intent Android replays when the app comes back from the list of recent apps.
     */
    static SharedImages imagesOf(Intent intent) {
        List<Uri> images = new ArrayList<>();
        if (intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        boolean one = Intent.ACTION_SEND.equals(intent.getAction());
        if (!one && !Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) return null;
        String type = intent.getType();
        if (type == null || !type.startsWith("image/")) return null;
        List<Uri> sent = new ArrayList<>();
        if (one) sent.add(Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : legacyStream(intent));
        else {
            List<Uri> all = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class) : legacyStreams(intent);
            if (all != null) sent.addAll(all);
        }
        for (Uri uri : sent) {
            // a picture another app hands over, never a file path into this app's own storage
            if (uri != null && "content".equals(uri.getScheme()) && images.size() < MAX_IMAGES) images.add(uri);
        }
        return new SharedImages(images, sent.size());
    }

    @SuppressWarnings("deprecation")
    private static Uri legacyStream(Intent intent) {
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> legacyStreams(Intent intent) {
        return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
    }

    static synchronized void keep(SharedImages images) {
        pending = images;
    }

    private static synchronized SharedImages takePending() {
        SharedImages images = pending;
        pending = null;
        return images;
    }

    @PluginMethod
    public void take(PluginCall call) {
        SharedImages share = takePending();
        if (share == null) {
            call.resolve(new JSObject());
            return;
        }
        JSArray images = new JSArray();
        String first = null;
        for (Uri uri : share.uris()) {
            // one picture of several that cannot be read is left out; the others still go
            try {
                Bitmap bitmap = Build.VERSION.SDK_INT >= 28 ? decode(uri) : decodeLegacy(uri);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out);
                bitmap.recycle();
                String data = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                if (first == null) first = data;
                images.put(new JSObject().put("data", data).put("mime", "image/jpeg"));
            } catch (Exception | OutOfMemoryError e) {
                // next picture
            }
        }
        if (first == null) {
            call.reject("The shared picture could not be read", "failed");
            return;
        }
        call.resolve(new JSObject().put("total", share.total()).put("images", images).put("data", first).put("mime", "image/jpeg"));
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
