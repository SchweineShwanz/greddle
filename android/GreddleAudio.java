package PKG;

import android.Manifest;
import android.content.Context;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTimestamp;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

// Greddle's native input: records through Android's own audio system (AudioRecord) on its own thread,
// so a busy screen can never make it skip. Blocks of audio go to the web side with their capture time.
@CapacitorPlugin(name = "GreddleAudio", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "mic") })
public class GreddleAudio extends Plugin {
    private AudioRecord rec;
    private Thread th;
    private volatile boolean run;
    private AudioDeviceCallback cb;

    private AudioManager am() { return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE); }

    private static String typeName(int t) {
        switch (t) {
            case AudioDeviceInfo.TYPE_BUILTIN_MIC: return "phone mic";
            case AudioDeviceInfo.TYPE_USB_DEVICE: return "USB";
            case AudioDeviceInfo.TYPE_USB_HEADSET: return "USB headset";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET: return "headset mic";
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO: return "Bluetooth";
            case AudioDeviceInfo.TYPE_TELEPHONY: return "telephony";
            default: return "input " + t;
        }
    }
    private static String label(AudioDeviceInfo d) {
        String n = d.getProductName() == null ? "" : d.getProductName().toString().trim();
        String t = typeName(d.getType());
        return n.isEmpty() ? t : n + " (" + t + ")";
    }

    @Override
    public void load() {
        cb = new AudioDeviceCallback() {
            @Override public void onAudioDevicesAdded(AudioDeviceInfo[] added) { notifyListeners("devices", new JSObject()); }
            @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { notifyListeners("devices", new JSObject()); }
        };
        am().registerAudioDeviceCallback(cb, new Handler(Looper.getMainLooper()));
    }

    @PluginMethod
    public void devices(PluginCall call) {
        JSArray arr = new JSArray();
        for (AudioDeviceInfo d : am().getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            int t = d.getType();
            // only inputs you can actually record from (no internal echo-reference or remote-submix inputs)
            if (t != AudioDeviceInfo.TYPE_BUILTIN_MIC && t != AudioDeviceInfo.TYPE_USB_DEVICE && t != AudioDeviceInfo.TYPE_USB_HEADSET && t != AudioDeviceInfo.TYPE_USB_ACCESSORY
                && t != AudioDeviceInfo.TYPE_WIRED_HEADSET && t != AudioDeviceInfo.TYPE_BLUETOOTH_SCO && t != AudioDeviceInfo.TYPE_LINE_ANALOG && t != AudioDeviceInfo.TYPE_LINE_DIGITAL) continue;
            String lb = label(d);
            if (t == AudioDeviceInfo.TYPE_BUILTIN_MIC) { String ad = d.getAddress() == null ? "" : d.getAddress().toLowerCase(); lb = ad.contains("back") ? "phone mic (back)" : ad.contains("bottom") ? "phone mic (bottom)" : ad.contains("top") ? "phone mic (top)" : "phone mic"; }
            for (int k = 0; k < arr.length(); k++) { try { if (lb.equals(arr.getJSONObject(k).getString("label"))) { lb = lb + " " + (k + 2); break; } } catch (Exception e) { } }
            JSObject o = new JSObject();
            o.put("id", d.getId()); o.put("label", lb); o.put("type", t);
            JSArray rates = new JSArray(); for (int r : d.getSampleRates()) rates.put(r);
            o.put("rates", rates);
            arr.put(o);
        }
        JSObject out = new JSObject(); out.put("devices", arr); call.resolve(out);
    }

    @PluginMethod
    public void clock(PluginCall call) { JSObject o = new JSObject(); o.put("nanos", System.nanoTime()); call.resolve(o); }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) { requestPermissionForAlias("mic", call, "micAnswered"); return; }
        begin(call);
    }
    @PermissionCallback
    private void micAnswered(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) begin(call); else call.reject("Microphone not allowed");
    }

    private void begin(PluginCall call) {
        halt();
        final int rate = call.getInt("rate", 48000);
        final int want = call.getInt("channels", 2);
        final int devId = call.getInt("device", 0);
        try {
            int mask = want == 2 ? AudioFormat.CHANNEL_IN_STEREO : AudioFormat.CHANNEL_IN_MONO;
            int min = AudioRecord.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_FLOAT);
            if (min <= 0) { mask = AudioFormat.CHANNEL_IN_MONO; min = AudioRecord.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_FLOAT); }
            int bytes = Math.max(min * 4, rate * 4 * 2 / 2); // at least half a second of room
            int source = MediaRecorder.AudioSource.VOICE_RECOGNITION; // the least processed source everywhere
            if (Build.VERSION.SDK_INT >= 24 && "true".equals(am().getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED))) source = MediaRecorder.AudioSource.UNPROCESSED;
            AudioRecord r = new AudioRecord.Builder()
                .setAudioSource(source)
                .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(rate).setChannelMask(mask).build())
                .setBufferSizeInBytes(bytes)
                .build();
            if (r.getState() != AudioRecord.STATE_INITIALIZED) { r.release(); call.reject("The input could not be opened"); return; }
            if (devId != 0) for (AudioDeviceInfo d : am().getDevices(AudioManager.GET_DEVICES_INPUTS)) if (d.getId() == devId) r.setPreferredDevice(d);
            r.startRecording();
            rec = r;
            run = true;
            final int ch = r.getChannelCount();
            th = new Thread(() -> loop(r, rate, ch), "greddle-input");
            th.setPriority(Thread.MAX_PRIORITY);
            th.start();
            // which device it really ended up on (Android can refuse the preferred one)
            AudioDeviceInfo routed = null;
            for (int k = 0; k < 20 && routed == null; k++) { routed = r.getRoutedDevice(); if (routed == null) Thread.sleep(25); }
            JSObject o = new JSObject();
            o.put("rate", r.getSampleRate()); o.put("channels", ch);
            o.put("label", routed != null ? label(routed) : "Default input");
            o.put("device", routed != null ? routed.getId() : 0);
            o.put("source", source == MediaRecorder.AudioSource.UNPROCESSED ? "unprocessed" : "voice recognition");
            call.resolve(o);
        } catch (Exception e) { halt(); call.reject("Input failed: " + e.getMessage()); }
    }

    private void loop(AudioRecord r, int rate, int ch) {
        final int block = 2048;
        float[] buf = new float[block * ch];
        long frames = 0;
        AudioTimestamp ts = new AudioTimestamp();
        ByteBuffer bb = ByteBuffer.allocate(buf.length * 4).order(ByteOrder.LITTLE_ENDIAN);
        while (run) {
            int n = r.read(buf, 0, buf.length, AudioRecord.READ_BLOCKING);
            if (n <= 0) { if (!run) break; try { Thread.sleep(5); } catch (InterruptedException e) { break; } continue; }
            int fr = n / ch;
            long nanos = -1;
            if (Build.VERSION.SDK_INT >= 24 && r.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS)
                nanos = ts.nanoTime + (long) ((frames - ts.framePosition) * 1e9 / rate); // capture time of this block's first frame
            bb.clear(); bb.asFloatBuffer().put(buf, 0, n); bb.limit(n * 4);
            byte[] bytes = new byte[n * 4]; bb.get(bytes);
            JSObject o = new JSObject();
            o.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            o.put("frame", frames); o.put("n", fr); o.put("ch", ch); o.put("nanos", nanos);
            notifyListeners("input", o);
            frames += fr;
        }
    }

    private void halt() {
        run = false;
        if (th != null) { try { th.join(500); } catch (InterruptedException e) { } th = null; }
        if (rec != null) { try { rec.stop(); } catch (Exception e) { } rec.release(); rec = null; }
    }

    @PluginMethod
    public void stop(PluginCall call) { halt(); call.resolve(); }

    @Override
    protected void handleOnDestroy() { halt(); if (cb != null) am().unregisterAudioDeviceCallback(cb); }
}
