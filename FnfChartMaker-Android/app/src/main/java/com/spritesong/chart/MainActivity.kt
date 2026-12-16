package com.spritesong.chart

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.documentfile.provider.DocumentFile
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch

class MainActivity : AppCompatActivity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private class Transfer(val mode: String, val name: String, val mime: String, val file: File) {
        val out = FileOutputStream(file)
    }
    private val transfers = ConcurrentHashMap<String, Transfer>()
    private var pendingSave: Pair<String, File>? = null
    private var treeToken: String? = null

    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        val result: Array<Uri>? = if (r.resultCode == Activity.RESULT_OK && data != null) {
            val single = data.data
            val clip = data.clipData
            if (single != null) arrayOf(single)
            else if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri }
            else null
        } else null
        fileCallback?.onReceiveValue(result)
        fileCallback = null
    }

    private val createDoc = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val pending = pendingSave ?: return@registerForActivityResult
        pendingSave = null
        val token = pending.first
        val src = pending.second
        val uri = r.data?.data
        if (r.resultCode == Activity.RESULT_OK && uri != null) {
            Thread {
                try {
                    contentResolver.openOutputStream(uri)?.use { o -> src.inputStream().use { it.copyTo(o) } }
                    js(token, true, "the location you picked")
                } catch (e: Exception) {
                    js(token, false, "Could not save the file: " + e.message)
                } finally { src.delete() }
            }.start()
        } else {
            js(token, false, "Save cancelled.")
            src.delete()
        }
    }

    private val pickTree = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val token = treeToken ?: return@registerForActivityResult
        treeToken = null
        val uri = r.data?.data
        if (r.resultCode == Activity.RESULT_OK && uri != null) {
            Thread { sendTree(token, uri) }.start()
        } else {
            jsRaw("window.onAndroidFolderDone('$token',false,'Cancelled.')")
        }
    }

    private fun jsRaw(code: String) {
        runOnUiThread { web.evaluateJavascript(code, null) }
    }

    // Runs on a worker thread and waits for the page to finish, so big folders don't flood the UI queue.
    private fun jsSync(code: String) {
        val latch = CountDownLatch(1)
        runOnUiThread { web.evaluateJavascript(code) { latch.countDown() } }
        latch.await()
    }

    private fun js(token: String, ok: Boolean, msg: String) {
        jsRaw("window.onAndroidResult('$token',$ok,${JSONObject.quote(msg)})")
    }

    private fun readFully(ins: InputStream, buf: ByteArray): Int {
        var n = 0
        while (n < buf.size) {
            val r = ins.read(buf, n, buf.size - n)
            if (r < 0) break
            n += r
        }
        return n
    }

    private fun sendFile(token: String, path: String, uri: Uri) {
        val quotedPath = JSONObject.quote(path)
        contentResolver.openInputStream(uri)?.use { ins ->
            val buf = ByteArray(3 * 256 * 1024)
            while (true) {
                val n = readFully(ins, buf)
                if (n <= 0) break
                val b64 = Base64.encodeToString(buf, 0, n, Base64.NO_WRAP)
                jsSync("window.onAndroidFolderFile('$token',$quotedPath,'$b64')")
                if (n < buf.size) break
            }
        }
        jsSync("window.onAndroidFolderFile('$token',$quotedPath,'')")
    }

    private fun sendTree(token: String, uri: Uri) {
        try {
            val root = DocumentFile.fromTreeUri(this, uri) ?: throw Exception("Could not open that folder.")
            val allowed = setOf("json", "png", "xml", "txt", "jpg", "jpeg")
            var total = 0L
            fun walk(dir: DocumentFile, prefix: String, depth: Int) {
                if (depth > 8) return
                for (f in dir.listFiles()) {
                    val name = f.name ?: continue
                    if (f.isDirectory) {
                        walk(f, "$prefix$name/", depth + 1)
                    } else {
                        val ext = name.substringAfterLast('.', "").lowercase()
                        if (ext !in allowed) continue
                        val size = f.length()
                        if (size > 80L * 1024 * 1024) continue
                        total += size
                        if (total > 400L * 1024 * 1024) throw Exception("That folder has over 400 MB of assets. Pick a smaller mod folder.")
                        sendFile(token, "$prefix$name", f.uri)
                    }
                }
            }
            walk(root, "", 0)
            jsRaw("window.onAndroidFolderDone('$token',true,'')")
        } catch (e: Exception) {
            jsRaw("window.onAndroidFolderDone('$token',false,${JSONObject.quote(e.message ?: "Could not read that folder.")})")
        }
    }

    inner class Host {
        @JavascriptInterface
        fun begin(token: String, mode: String, name: String, mime: String) {
            val dir = File(cacheDir, "share").apply { mkdirs() }
            val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
            transfers[token] = Transfer(mode, safe, mime, File(dir, safe))
        }

        @JavascriptInterface
        fun chunk(token: String, b64: String) {
            transfers[token]?.out?.write(Base64.decode(b64, Base64.DEFAULT))
        }

        @JavascriptInterface
        fun finish(token: String) {
            val t = transfers.remove(token) ?: return
            t.out.close()
            runOnUiThread {
                if (t.mode == "share") {
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", t.file)
                    val send = Intent(Intent.ACTION_SEND).apply {
                        type = t.mime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(Intent.createChooser(send, "Share " + t.name))
                    js(token, true, "Shared " + t.name + ".")
                } else {
                    pendingSave = Pair(token, t.file)
                    createDoc.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = t.mime
                        putExtra(Intent.EXTRA_TITLE, t.name)
                    })
                }
            }
        }

        @JavascriptInterface
        fun pickFolder(token: String) {
            runOnUiThread {
                treeToken = token
                try {
                    pickTree.launch(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE))
                } catch (e: Exception) {
                    treeToken = null
                    jsRaw("window.onAndroidFolderDone('$token',false,'No folder picker was found on this phone.')")
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        setContentView(web)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val resp = loader.shouldInterceptRequest(request.url) ?: return null
                val path = request.url.path ?: ""
                // Make sure the converter's script and WebAssembly files get the right MIME types.
                if (path.endsWith(".wasm")) return WebResourceResponse("application/wasm", null, resp.data)
                if (path.endsWith(".js")) return WebResourceResponse("text/javascript", "utf-8", resp.data)
                return resp
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(w: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                val i = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                return try {
                    pickFile.launch(i); true
                } catch (e: Exception) {
                    fileCallback = null
                    Toast.makeText(this@MainActivity, "No file picker found.", Toast.LENGTH_LONG).show()
                    false
                }
            }
        }
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
        }
        web.addJavascriptInterface(Host(), "AndroidHost")
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { finish() }
        })
        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}
