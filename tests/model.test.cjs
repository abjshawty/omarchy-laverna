// node --test tests/  (.cjs: the repo package.json is "type": "module")
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadModel() {
  const file = path.join(__dirname, "..", "Model.js");
  const src = fs.readFileSync(file, "utf8").replace(/^\s*\.pragma\b.*$/m, "");
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: file });
  return ctx;
}
const M = loadModel();
const plain = (x) => JSON.parse(JSON.stringify(x));

test("splitUrls keeps only http(s) links, de-duplicated", () => {
  const got = M.splitUrls("https://youtu.be/a\n  -o /etc/passwd http://x.org/v https://youtu.be/a file:///etc ftp://h");
  assert.deepEqual(plain(got), ["https://youtu.be/a", "http://x.org/v"]);
});

test("splitUrls refuses oversized and flag-shaped input", () => {
  assert.equal(M.splitUrls("https://a.b/" + "x".repeat(3000)).length, 0);
  assert.equal(M.splitUrls("--exec=rm").length, 0);
  assert.equal(M.splitUrls("").length, 0);
});

test("parseSettings falls back on missing or hostile values", () => {
  const s = M.parseSettings(JSON.stringify({
    output_dir: null,
    filename_template: "-oops",
    cookies_from_browser: "--exec rm",
    rate_limit: "1M; rm",
    default_preset: "8k",
    ytdlp_path: "yt-dlp-custom",
    subtitles: { include_by_default: true, languages: "-x" }
  }), "/home/u");
  assert.equal(s.outputDir, "/home/u/Videos");
  assert.equal(s.template, M.DEFAULT_TEMPLATE);
  assert.equal(s.cookies, "");
  assert.equal(s.rateLimit, "");
  assert.equal(s.preset, "best");
  assert.equal(s.ytdlp, "yt-dlp");
  assert.equal(s.subtitles, true);
  assert.equal(s.subLangs, "en");
});

test("parseSettings survives broken JSON", () => {
  const s = M.parseSettings("{nope", "/h");
  assert.equal(s.outputDir, "/h/Videos");
  assert.equal(s.container, "mkv");
});

test("parseSettings reads a real Laverna file", () => {
  const s = M.parseSettings(JSON.stringify({
    output_dir: "~/Downloads/vids", container: "mp4", cookies_from_browser: "zen", rate_limit: "2M", default_preset: "1080p"
  }), "/home/u");
  assert.equal(s.outputDir, "/home/u/Downloads/vids");
  assert.equal(s.container, "mp4");
  assert.equal(s.cookies, "zen");
  assert.equal(s.rateLimit, "2M");
  assert.equal(s.preset, "1080p");
});

test("zenProfile prefers the Install default", () => {
  const ini = "[Profile0]\nPath=a.default\nIsRelative=1\nDefault=1\n\n[Profile1]\nPath=b.main\nIsRelative=1\n\n[Install123]\nDefault=b.main\n";
  assert.deepEqual(plain(M.defaultProfile(ini)), { path: "b.main", relative: true });
  assert.deepEqual(plain(M.defaultProfile("[Profile0]\nPath=x\nDefault=1\n")), { path: "x", relative: true });
  assert.equal(M.defaultProfile(""), null);
});

test("browsers: forks map to firefox:<profile>, others pass through as written", () => {
  const arg = (b) => M.cookieArg(M.mergeSettings("", { cookiesFromBrowser: b }, "/h").cookies, "/p");
  assert.equal(arg("chrome+gnomekeyring:Profile 1"), "chrome+gnomekeyring:Profile 1");
  assert.equal(arg("vivaldi:Default"), "vivaldi:Default");
  assert.equal(arg("firefox::none"), "firefox::none");
  for (const fork of ["zen", "Zen", "librewolf", "floorp", "waterfox"]) assert.equal(arg(fork), "firefox:/p");
  assert.equal(arg("none"), "");
  assert.equal(arg("-x"), "");
  assert.equal(M.cookieArg("librewolf", ""), "");
  assert.deepEqual(plain(M.forkRoots("zen", "/h", "/h/.config")), ["/h/.config/zen", "/h/.zen", "/h/.var/app/app.zen_browser.zen/.zen"]);
  assert.equal(M.forkProfileDir("[Profile0]\nPath=abc.default\nIsRelative=1\n", "/h/.zen"), "/h/.zen/abc.default");
  assert.equal(M.forkProfileDir("[Profile0]\nPath=/abs/p\nIsRelative=0\n", "/h/.zen"), "/abs/p");
  assert.equal(M.forkOf("chromium"), "");
});

test("cookieArg maps zen to firefox:<dir>", () => {
  assert.equal(M.cookieArg("zen", "/p"), "firefox:/p");
  assert.equal(M.cookieArg("zen", ""), "");
  assert.equal(M.cookieArg("firefox", ""), "firefox");
});

test("downloadArgs ends with -- url and maps presets like Laverna", () => {
  const s = M.parseSettings(JSON.stringify({ container: "mp4", rate_limit: "1M" }), "/h");
  const a = plain(M.downloadArgs("https://youtu.be/x", "720p", s, "firefox:/p"));
  assert.deepEqual(a.slice(-2), ["--", "https://youtu.be/x"]);
  assert.equal(a[a.indexOf("-S") + 1], "vcodec:h264,acodec:aac,res:720");
  assert.equal(a[a.indexOf("--merge-output-format") + 1], "mp4");
  assert.equal(a[a.indexOf("--cookies-from-browser") + 1], "firefox:/p");
  assert.equal(a[a.indexOf("-r") + 1], "1M");

  const audio = plain(M.downloadArgs("https://a.b/c", "audio", M.parseSettings("{}", "/h"), ""));
  assert.ok(audio.includes("-x"));
  assert.ok(!audio.includes("--merge-output-format"));
  assert.ok(!audio.includes("--cookies-from-browser"));
});

test("parseLine reads progress, title, file, error", () => {
  const p = M.parseLine('[lv] {"status":"downloading","downloaded":50,"total":200,"total_estimate":null,"speed":10.5,"eta":15,"vcodec":"avc1","acodec":"none"}');
  assert.equal(p.kind, "progress");
  assert.equal(p.phase, "video");
  assert.equal(p.fraction, 0.25);
  assert.equal(p.eta, 15);

  const est = M.parseLine('[lv] {"status":"downloading","downloaded":10,"total":null,"total_estimate":40,"speed":null,"eta":null,"vcodec":null,"acodec":null}');
  assert.equal(est.fraction, 0.25);

  assert.equal(M.parseLine('[lv-pp] {"status":"started","postprocessor":"Merger"}').name, "Merger");
  assert.equal(M.parseLine("[lv-title] Some video").text, "Some video");
  assert.equal(M.parseLine("[lv-file] /h/Videos/a.mkv").path, "/h/Videos/a.mkv");
  assert.equal(M.parseLine("ERROR: [youtube] x: Video unavailable").text, "[youtube] x: Video unavailable");
  assert.equal(M.parseLine("[lv] {not json").kind, "other");
});

test("markup-shaped titles are kept as text and stripped for notifications", () => {
  const t = M.parseLine('[lv-title] <img src="https://example.invalid/tracker">').text;
  assert.equal(t, '<img src="https://example.invalid/tracker">');
  assert.equal(M.noMarkup(t), 'img src="https://example.invalid/tracker"');
});

test("formatting helpers", () => {
  const fmt = (n, d) => n.toFixed(d);
  assert.equal(M.formatBytes(1536, fmt), "1.5 KiB");
  assert.equal(M.formatBytes(null, fmt), "");
  assert.equal(M.formatEta(3725), "1:02:05");
  assert.equal(M.formatEta(65), "1:05");
  assert.equal(M.hostOf("https://www.youtube.com/watch?v=x"), "youtube.com");
  assert.equal(M.barPercent(0.426), 42);
  assert.equal(M.barPercent(null), -1);
});

test("mergeSettings: plugin settings win, empty or 'laverna' inherits", () => {
  const laverna = JSON.stringify({ output_dir: "/lv", container: "mp4", cookies_from_browser: "zen", subtitles: { include_by_default: true, languages: "fr" } });
  const inherit = M.mergeSettings(laverna, { outputDir: "", container: "laverna", cookiesFromBrowser: "" }, "/h");
  assert.equal(inherit.outputDir, "/lv");
  assert.equal(inherit.container, "mp4");
  assert.equal(inherit.cookies, "zen");
  assert.equal(inherit.subLangs, "fr");
  assert.equal(inherit.notifications, true);

  const own = M.mergeSettings(laverna, { outputDir: "~/Clips", container: "webm", cookiesFromBrowser: "none", subtitles: "off", quality: "720p", notifications: false }, "/h");
  assert.equal(own.outputDir, "/h/Clips");
  assert.equal(own.container, "webm");
  assert.equal(own.cookies, "");
  assert.equal(own.subtitles, false);
  assert.equal(own.preset, "720p");
  assert.equal(own.notifications, false);
});

test("mergeSettings works without Laverna and can ignore its file", () => {
  const none = M.mergeSettings("", {}, "/h");
  assert.equal(none.outputDir, "/h/Videos");
  assert.equal(none.container, "mkv");
  assert.equal(none.preset, "best");

  const ignored = M.mergeSettings(JSON.stringify({ output_dir: "/lv" }), { readLavernaSettings: false }, "/h");
  assert.equal(ignored.outputDir, "/h/Videos");
});

test("mergeSettings still validates plugin values", () => {
  const s = M.mergeSettings("", { cookiesFromBrowser: "--exec x", rateLimit: "1M; rm", quality: "8k", filenameTemplate: "-o" }, "/h");
  assert.equal(s.cookies, "");
  assert.equal(s.rateLimit, "");
  assert.equal(s.preset, "best");
  assert.equal(s.template, M.DEFAULT_TEMPLATE);
});
