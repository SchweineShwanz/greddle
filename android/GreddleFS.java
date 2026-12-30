package PKG;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.system.Os;
import android.system.StructStatVfs;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

// Greddle's project folders: one folder the user picks once (phone or SD card), reached through
// Android's storage framework. Paths are relative to that folder, like "Demo song/Recordings/R01.wav".
@CapacitorPlugin(name = "GreddleFS")
public class GreddleFS extends Plugin {
    private final Map<String, Uri> cache = new HashMap<>();

    private SharedPreferences prefs() { return getContext().getSharedPreferences("greddle_fs", Context.MODE_PRIVATE); }
    private ContentResolver cr() { return getContext().getContentResolver(); }
    private Uri tree() { String s = prefs().getString("root", null); return s == null ? null : Uri.parse(s); }
    private Uri rootDoc() { Uri t = tree(); return DocumentsContract.buildDocumentUriUsingTree(t, DocumentsContract.getTreeDocumentId(t)); }

    private Uri child(Uri parent, String name) {
        Uri t = tree();
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(t, DocumentsContract.getDocumentId(parent));
        try (Cursor c = cr().query(kids, new String[]{Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (c != null) while (c.moveToNext()) if (name.equals(c.getString(1))) return DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0));
        }
        return null;
    }
    // walks the path; with create, makes missing folders (and the file itself when asFile)
    private Uri resolve(String path, boolean create, boolean asFile) throws Exception {
        if (tree() == null) throw new Exception("No projects folder chosen");
        path = path == null ? "" : path.replaceAll("^/+|/+$", "");
        if (path.isEmpty()) return rootDoc();
        Uri hit = cache.get(path);
        if (hit != null) return hit;
        String[] parts = path.split("/");
        Uri cur = rootDoc();
        StringBuilder sofar = new StringBuilder();
        for (int i = 0; i < parts.length; i++) {
            if (sofar.length() > 0) sofar.append('/');
            sofar.append(parts[i]);
            Uri known = cache.get(sofar.toString());
            Uri next = known != null ? known : child(cur, parts[i]);
            if (next == null) {
                if (!create) return null;
                boolean last = i == parts.length - 1;
                next = DocumentsContract.createDocument(cr(), cur, last && asFile ? "application/octet-stream" : Document.MIME_TYPE_DIR, parts[i]);
                if (next == null) throw new Exception("Could not create " + sofar);
            }
            cache.put(sofar.toString(), next);
            cur = next;
        }
        return cur;
    }
    private void forget(String path) {
        Iterator<String> it = cache.keySet().iterator();
        while (it.hasNext()) { String k = it.next(); if (k.equals(path) || k.startsWith(path + "/")) it.remove(); }
    }
    private String rootName() {
        try (Cursor c = cr().query(rootDoc(), new String[]{Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception e) { }
        return "Greddle";
    }

    @PluginMethod
    public void getRoot(PluginCall call) {
        JSObject o = new JSObject();
        Uri t = tree();
        boolean ok = false;
        if (t != null) {
            for (UriPermission p : cr().getPersistedUriPermissions()) if (p.getUri().equals(t) && p.isWritePermission()) ok = true;
            if (ok) { try (Cursor c = cr().query(rootDoc(), new String[]{Document.COLUMN_DOCUMENT_ID}, null, null, null)) { ok = c != null && c.moveToFirst(); } catch (Exception e) { ok = false; } }
            o.put("uri", t.toString());
        }
        o.put("ok", ok);
        if (ok) o.put("name", rootName());
        call.resolve(o);
    }

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, i, "picked");
    }
    @ActivityCallback
    private void picked(PluginCall call, ActivityResult r) {
        if (call == null) return;
        if (r.getResultCode() != Activity.RESULT_OK || r.getData() == null || r.getData().getData() == null) { call.reject("cancelled"); return; }
        Uri u = r.getData().getData();
        try { cr().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
        catch (Exception e) { call.reject("No permission for that folder: " + e.getMessage()); return; }
        prefs().edit().putString("root", u.toString()).apply();
        cache.clear();
        JSObject o = new JSObject(); o.put("ok", true); o.put("name", rootName());
        call.resolve(o);
    }

    @PluginMethod
    public void list(PluginCall call) {
        try {
            Uri dir = resolve(call.getString("path", ""), false, false);
            JSArray arr = new JSArray();
            if (dir != null) {
                Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree(), DocumentsContract.getDocumentId(dir));
                try (Cursor c = cr().query(kids, new String[]{Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE}, null, null, null)) {
                    if (c != null) while (c.moveToNext()) {
                        JSObject e = new JSObject();
                        e.put("name", c.getString(0));
                        e.put("dir", Document.MIME_TYPE_DIR.equals(c.getString(1)));
                        e.put("size", c.isNull(2) ? 0 : c.getLong(2));
                        arr.put(e);
                    }
                }
            }
            JSObject o = new JSObject(); o.put("entries", arr); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void mkdirs(PluginCall call) {
        try { resolve(call.getString("path", ""), true, false); call.resolve(); } catch (Exception e) { call.reject(e.getMessage()); }
    }

    private byte[] read(Uri u, long offset, long length) throws Exception {
        try (ParcelFileDescriptor pfd = cr().openFileDescriptor(u, "r"); FileInputStream in = new FileInputStream(pfd.getFileDescriptor()); FileChannel ch = in.getChannel()) {
            long size = ch.size();
            if (length < 0) length = size - offset;
            length = Math.max(0, Math.min(length, size - offset));
            ByteBuffer b = ByteBuffer.allocate((int) length);
            ch.position(offset);
            while (b.hasRemaining()) { if (ch.read(b) < 0) break; }
            byte[] out = new byte[b.position()];
            b.flip(); b.get(out);
            return out;
        }
    }
    @PluginMethod
    public void readFile(PluginCall call) {
        try {
            Uri u = resolve(call.getString("path"), false, true);
            if (u == null) { call.reject("missing"); return; }
            JSObject o = new JSObject(); o.put("data", Base64.encodeToString(read(u, 0, -1), Base64.NO_WRAP)); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    @PluginMethod
    public void readRange(PluginCall call) {
        try {
            Uri u = resolve(call.getString("path"), false, true);
            if (u == null) { call.reject("missing"); return; }
            long off = (long) (double) call.getDouble("offset", 0.0), len = (long) (double) call.getDouble("length", 0.0);
            JSObject o = new JSObject(); o.put("data", Base64.encodeToString(read(u, off, len), Base64.NO_WRAP)); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    private void write(Uri u, long offset, byte[] data, boolean truncate) throws Exception {
        try (ParcelFileDescriptor pfd = cr().openFileDescriptor(u, "rw"); FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor()); FileChannel ch = out.getChannel()) {
            if (truncate) ch.truncate(0);
            ch.position(offset);
            ByteBuffer b = ByteBuffer.wrap(data);
            while (b.hasRemaining()) ch.write(b);
            ch.force(false);
        }
    }
    @PluginMethod
    public void writeFile(PluginCall call) {
        try {
            Uri u = resolve(call.getString("path"), true, true);
            write(u, 0, Base64.decode(call.getString("data", ""), Base64.DEFAULT), true);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    @PluginMethod
    public void writeAt(PluginCall call) {
        try {
            Uri u = resolve(call.getString("path"), true, true);
            long off = (long) (double) call.getDouble("offset", 0.0);
            write(u, off, Base64.decode(call.getString("data", ""), Base64.DEFAULT), call.getBoolean("truncate", false));
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        try {
            String p = call.getString("path");
            Uri u = resolve(p, false, false);
            if (u != null) DocumentsContract.deleteDocument(cr(), u);
            forget(p);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    @PluginMethod
    public void rename(PluginCall call) {
        try {
            String p = call.getString("path");
            Uri u = resolve(p, false, false);
            if (u == null) { call.reject("missing"); return; }
            DocumentsContract.renameDocument(cr(), u, call.getString("name"));
            forget(p);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void freeSpace(PluginCall call) {
        try {
            Uri u = resolve(".greddle", true, true);
            long free;
            try (ParcelFileDescriptor pfd = cr().openFileDescriptor(u, "r")) {
                StructStatVfs s = Os.fstatvfs(pfd.getFileDescriptor());
                free = s.f_bavail * s.f_frsize;
            }
            JSObject o = new JSObject(); o.put("free", free); o.put("name", rootName()); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    // ---------- copying without passing the audio through the web side ----------
    // a range of one file into another file (both in the projects folder), e.g. a WAV piece into the project file
    @PluginMethod
    public void copyRange(PluginCall call) {
        try {
            Uri from = resolve(call.getString("from"), false, true);
            if (from == null) { call.reject("missing"); return; }
            Uri to = resolve(call.getString("to"), true, true);
            long off = (long) (double) call.getDouble("offset", 0.0), len = (long) (double) call.getDouble("length", 0.0), at = (long) (double) call.getDouble("toOffset", 0.0);
            long done = 0;
            try (ParcelFileDescriptor a = cr().openFileDescriptor(from, "r"); FileInputStream in = new FileInputStream(a.getFileDescriptor()); FileChannel src = in.getChannel();
                 ParcelFileDescriptor b = cr().openFileDescriptor(to, "rw"); FileOutputStream out = new FileOutputStream(b.getFileDescriptor()); FileChannel dst = out.getChannel()) {
                if (call.getBoolean("truncate", false)) dst.truncate(at);
                ByteBuffer buf = ByteBuffer.allocate(1 << 20);
                src.position(off); dst.position(at);
                while (done < len) {
                    buf.clear(); if (len - done < buf.capacity()) buf.limit((int) (len - done));
                    int n = src.read(buf); if (n <= 0) break;
                    buf.flip(); while (buf.hasRemaining()) dst.write(buf);
                    done += n;
                }
                dst.force(false);
            }
            JSObject o = new JSObject(); o.put("copied", done); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    @PluginMethod
    public void truncate(PluginCall call) {
        try {
            Uri u = resolve(call.getString("path"), false, true);
            if (u == null) { call.reject("missing"); return; }
            long size = (long) (double) call.getDouble("size", 0.0);
            try (ParcelFileDescriptor pfd = cr().openFileDescriptor(u, "rw"); FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor())) { out.getChannel().truncate(size); }
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    // ---------- moving projects from the previous folder (another tree) into the current one ----------
    private Uri docIn(Uri t, String path) {
        Uri cur = DocumentsContract.buildDocumentUriUsingTree(t, DocumentsContract.getTreeDocumentId(t));
        path = path == null ? "" : path.replaceAll("^/+|/+$", "");
        if (path.isEmpty()) return cur;
        for (String part : path.split("/")) {
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(t, DocumentsContract.getDocumentId(cur));
            Uri next = null;
            try (Cursor c = cr().query(kids, new String[]{Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
                if (c != null) while (c.moveToNext()) if (part.equals(c.getString(1))) { next = DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0)); break; }
            }
            if (next == null) return null;
            cur = next;
        }
        return cur;
    }
    private static class Kid { String name; boolean dir; long size; Uri uri; }
    private java.util.List<Kid> kids(Uri t, Uri dir) {
        java.util.List<Kid> l = new java.util.ArrayList<>();
        Uri q = DocumentsContract.buildChildDocumentsUriUsingTree(t, DocumentsContract.getDocumentId(dir));
        try (Cursor c = cr().query(q, new String[]{Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE}, null, null, null)) {
            if (c != null) while (c.moveToNext()) {
                Kid k = new Kid(); k.uri = DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0)); k.name = c.getString(1);
                k.dir = Document.MIME_TYPE_DIR.equals(c.getString(2)); k.size = c.isNull(3) ? 0 : c.getLong(3); l.add(k);
            }
        }
        return l;
    }
    private long sizeOf(Uri t, Uri dir) { long s = 0; for (Kid k : kids(t, dir)) s += k.dir ? sizeOf(t, k.uri) : k.size; return s; }
    private long sizeOfDoc(Uri u) {
        try (Cursor c = cr().query(u, new String[]{Document.COLUMN_SIZE}, null, null, null)) { if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0); } catch (Exception e) { }
        return -1;
    }
    @PluginMethod
    public void measureIn(PluginCall call) {
        try {
            Uri t = Uri.parse(call.getString("root"));
            JSArray paths = call.getArray("paths");
            long total = 0;
            for (int i = 0; i < paths.length(); i++) { Uri d = docIn(t, paths.getString(i)); if (d != null) total += sizeOf(t, d); }
            JSObject o = new JSObject(); o.put("bytes", total); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    private long[] progress = new long[2];
    private long lastNote = 0;
    private void copyDir(Uri t, Uri src, Uri dst) throws Exception {
        for (Kid k : kids(t, src)) {
            if (k.dir) {
                Uri d = DocumentsContract.createDocument(cr(), dst, Document.MIME_TYPE_DIR, k.name);
                if (d == null) throw new Exception("Could not create folder " + k.name);
                copyDir(t, k.uri, d);
            } else {
                Uri f = DocumentsContract.createDocument(cr(), dst, "application/octet-stream", k.name);
                if (f == null) throw new Exception("Could not create " + k.name);
                long n = 0;
                try (InputStream in = cr().openInputStream(k.uri); OutputStream out = cr().openOutputStream(f, "w")) {
                    byte[] b = new byte[1 << 20]; int r;
                    while ((r = in.read(b)) > 0) {
                        out.write(b, 0, r); n += r; progress[0] += r;
                        long now = System.currentTimeMillis();
                        if (now - lastNote > 250) { lastNote = now; JSObject p = new JSObject(); p.put("done", progress[0]); p.put("total", progress[1]); notifyListeners("copy", p); }
                    }
                }
                if (n != k.size || sizeOfDoc(f) != k.size) throw new Exception("Copy of " + k.name + " doesn't match (" + n + " of " + k.size + " bytes)");
            }
        }
    }
    // copies <old folder>/<path> to <projects folder>/<name>, checks every file, leaves the old one alone
    @PluginMethod
    public void copyTree(PluginCall call) {
        final String root = call.getString("root"), path = call.getString("path"), name = call.getString("name", path);
        final boolean merge = call.getBoolean("merge", false);
        new Thread(() -> {
            try {
                Uri t = Uri.parse(root), src = docIn(t, path);
                if (src == null) { call.reject("missing"); return; }
                if (!merge && resolve(name, false, false) != null) { call.reject("A folder called " + name + " is already there"); return; }
                progress[0] = 0; progress[1] = sizeOf(t, src);
                Uri dst = resolve(name, true, false);
                copyDir(t, src, dst);
                JSObject p = new JSObject(); p.put("done", progress[0]); p.put("total", progress[1]); notifyListeners("copy", p);
                JSObject o = new JSObject(); o.put("bytes", progress[0]); call.resolve(o);
            } catch (Exception e) { call.reject(e.getMessage()); }
        }).start();
    }
    // the share sheet, for the notes list
    @PluginMethod
    public void share(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType("text/plain");
            i.putExtra(Intent.EXTRA_TEXT, call.getString("text", ""));
            i.putExtra(Intent.EXTRA_SUBJECT, call.getString("title", "Greddle notes"));
            Intent c = Intent.createChooser(i, call.getString("title", "Share"));
            c.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(c);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    // back to a folder Greddle used before (it still has permission for it)
    @PluginMethod
    public void useRoot(PluginCall call) {
        String u = call.getString("uri");
        boolean ok = false;
        for (UriPermission p : cr().getPersistedUriPermissions()) if (p.getUri().toString().equals(u) && p.isWritePermission()) ok = true;
        if (!ok) { call.reject("No permission for that folder anymore"); return; }
        prefs().edit().putString("root", u).apply();
        cache.clear();
        call.resolve();
    }
    @PluginMethod
    public void removeIn(PluginCall call) {
        try {
            Uri t = Uri.parse(call.getString("root")), d = docIn(t, call.getString("path"));
            if (d != null) DocumentsContract.deleteDocument(cr(), d);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
    @PluginMethod
    public void listIn(PluginCall call) {
        try {
            Uri t = Uri.parse(call.getString("root")), d = docIn(t, call.getString("path", ""));
            JSArray arr = new JSArray();
            if (d != null) for (Kid k : kids(t, d)) { JSObject e = new JSObject(); e.put("name", k.name); e.put("dir", k.dir); e.put("size", k.size); arr.put(e); }
            JSObject o = new JSObject(); o.put("entries", arr); call.resolve(o);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
}
