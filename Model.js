.pragma library

// Pure logic for the Laverna bar widget: which URLs to queue, the settings
// (the plugin's own, over Laverna's settings.json when it exists), the yt-dlp
// arguments for a download (mirroring the Laverna app's
// src-tauri/src/ytdlp/args.rs), and how to read yt-dlp's output.
// Nothing here touches QML, so tests/model.test.js runs it under node.

var PRESETS = ["best", "2160p", "1440p", "1080p", "720p", "480p", "audio"]
var CONTAINERS = ["mkv", "mp4", "webm"]
var AUDIO_FORMATS = ["original", "mp3", "m4a"]
var DEFAULT_TEMPLATE = "%(title)s [%(id)s].%(ext)s"
var MAX_URL = 2048
var MAX_BATCH = 50

var PROGRESS_PREFIX = "[lv] "
var POSTPROCESS_PREFIX = "[lv-pp] "
var TITLE_PREFIX = "[lv-title] "
var FILE_PREFIX = "[lv-file] "

// `|null` makes missing fields render as JSON null instead of a bare `NA`.
var PROGRESS_TEMPLATE = "download:[lv] {"
  + "\"status\":%(progress.status|null)j,"
  + "\"downloaded\":%(progress.downloaded_bytes|null)j,"
  + "\"total\":%(progress.total_bytes|null)j,"
  + "\"total_estimate\":%(progress.total_bytes_estimate|null)j,"
  + "\"speed\":%(progress.speed|null)j,"
  + "\"eta\":%(progress.eta|null)j,"
  + "\"vcodec\":%(info.vcodec|null)j,"
  + "\"acodec\":%(info.acodec|null)j"
  + "}"
var POSTPROCESS_TEMPLATE = "postprocess:[lv-pp] {"
  + "\"status\":%(progress.status|null)j,"
  + "\"postprocessor\":%(progress.postprocessor|null)j"
  + "}"

function hasControlChars(s) {
  return /[\u0000-\u001f\u007f]/.test(s)
}

// http(s) links from pasted text, split on whitespace, de-duplicated, at most
// MAX_BATCH. Anything else (words, file paths, flags) is dropped.
function splitUrls(text) {
  var out = []
  var parts = String(text || "").split(/\s+/)
  for (var i = 0; i < parts.length && out.length < MAX_BATCH; i++) {
    var p = parts[i]
    if (p.length === 0 || p.length > MAX_URL) continue
    if (!/^https?:\/\/[^\s\/]+/i.test(p)) continue
    if (hasControlChars(p)) continue
    if (out.indexOf(p) === -1) out.push(p)
  }
  return out
}

function pick(value, allowed, fallback) {
  return allowed.indexOf(value) !== -1 ? value : fallback
}

function boundedString(value, max) {
  if (typeof value !== "string") return ""
  if (value.length > max || hasControlChars(value)) return ""
  return value
}

// Laverna's ~/.config/laverna/settings.json, reduced to what a download
// needs and validated: every value ends up as a separate argv entry, but a
// value starting with "-" could still be read as a flag, so those are refused.
function parseSettings(text, home) {
  var raw = {}
  if (text && typeof text === "object") raw = text
  else try { raw = JSON.parse(text || "{}") || {} } catch (e) { raw = {} }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {}

  var outputDir = boundedString(raw.output_dir, 1024)
  if (outputDir.indexOf("~/") === 0) outputDir = home + outputDir.slice(1)
  if (outputDir === "" || outputDir.charAt(0) !== "/") outputDir = home + "/Videos"

  var template = boundedString(raw.filename_template, 512)
  if (template === "" || template.charAt(0) === "-") template = DEFAULT_TEMPLATE

  var subs = raw.subtitles && typeof raw.subtitles === "object" ? raw.subtitles : {}
  var langs = boundedString(subs.languages, 128)
  if (!/^[A-Za-z0-9_,.*+\-]+$/.test(langs) || langs.charAt(0) === "-") langs = "en"

  // One argv entry, so spaces are fine ("chrome:Profile 1"); a leading "-"
  // could still read as a flag.
  var cookies = boundedString(raw.cookies_from_browser, 512).trim()
  if (cookies.charAt(0) === "-") cookies = ""

  var rate = boundedString(raw.rate_limit, 32).trim()
  if (!/^\d+(\.\d+)?[KMG]?$/i.test(rate)) rate = ""

  function binary(p) {
    var v = boundedString(p, 1024)
    return v.charAt(0) === "/" ? v : ""
  }

  return {
    outputDir: outputDir,
    template: template,
    preset: pick(raw.default_preset, PRESETS, "best"),
    container: pick(raw.container, CONTAINERS, "mkv"),
    audioFormat: pick(raw.audio_format, AUDIO_FORMATS, "original"),
    subtitles: subs.include_by_default === true,
    subLangs: langs,
    autoSubs: subs.auto_generated === true,
    cookies: cookies,
    rateLimit: rate,
    ytdlp: binary(raw.ytdlp_path) || "yt-dlp",
    ffmpeg: binary(raw.ffmpeg_path)
  }
}

// The plugin's own settings (its shell.json entry, edited with
// `omarchy bar set abjshawty.laverna <key> <value>`) laid over Laverna's
// settings.json, then validated by parseSettings. An empty value or
// "laverna" means "use Laverna's value, or the default without Laverna".
var INHERIT = "laverna"

function inherits(v) {
  return v === undefined || v === null || v === "" || v === INHERIT
}

function mergeSettings(lavernaText, plugin, home) {
  plugin = plugin && typeof plugin === "object" ? plugin : {}
  var raw = {}
  if (plugin.readLavernaSettings !== false) {
    try { raw = JSON.parse(lavernaText || "{}") || {} } catch (e) { raw = {} }
    if (typeof raw !== "object" || Array.isArray(raw)) raw = {}
  }
  var subs = raw.subtitles && typeof raw.subtitles === "object" ? raw.subtitles : {}
  var merged = {}
  for (var k in raw) merged[k] = raw[k]
  merged.subtitles = { include_by_default: subs.include_by_default, languages: subs.languages, auto_generated: subs.auto_generated }

  function str(key) { return typeof plugin[key] === "string" ? plugin[key].trim() : plugin[key] }

  if (!inherits(str("outputDir"))) merged.output_dir = str("outputDir")
  if (!inherits(str("filenameTemplate"))) merged.filename_template = str("filenameTemplate")
  if (!inherits(str("quality"))) merged.default_preset = str("quality")
  if (!inherits(str("container"))) merged.container = str("container")
  if (!inherits(str("audioFormat"))) merged.audio_format = str("audioFormat")
  var cookies = str("cookiesFromBrowser")
  if (cookies === "none") merged.cookies_from_browser = null
  else if (!inherits(cookies)) merged.cookies_from_browser = cookies
  if (!inherits(str("rateLimit"))) merged.rate_limit = str("rateLimit")
  if (str("subtitles") === "on") merged.subtitles.include_by_default = true
  else if (str("subtitles") === "off") merged.subtitles.include_by_default = false
  if (!inherits(str("subtitleLanguages"))) merged.subtitles.languages = str("subtitleLanguages")
  if (str("autoCaptions") === "on") merged.subtitles.auto_generated = true
  else if (str("autoCaptions") === "off") merged.subtitles.auto_generated = false
  if (!inherits(str("ytdlpPath"))) merged.ytdlp_path = str("ytdlpPath")
  if (!inherits(str("ffmpegPath"))) merged.ffmpeg_path = str("ffmpegPath")

  var s = parseSettings(merged, home)
  s.notifications = plugin.notifications !== false
  return s
}

// The default profile from a Firefox-style profiles.ini, as Laverna's
// browsers.rs picks it: [Install…] Default= first, then a profile with
// Default=1, then the first. Returns { path, relative } or null.
function defaultProfile(ini) {
  var installDefault = null
  var profiles = []
  var section = ""
  var lines = String(ini || "").split(/\r?\n/)
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    var m = /^\[(.*)\]$/.exec(line)
    if (m) {
      section = m[1]
      if (section.indexOf("Profile") === 0) profiles.push({ path: "", relative: true, def: false })
      continue
    }
    var eq = line.indexOf("=")
    if (eq < 0) continue
    var key = line.slice(0, eq).trim()
    var value = line.slice(eq + 1).trim()
    if (section.indexOf("Install") === 0) {
      if (key === "Default" && installDefault === null) installDefault = value
    } else if (section.indexOf("Profile") === 0) {
      var p = profiles[profiles.length - 1]
      if (key === "Path") p.path = value
      else if (key === "IsRelative") p.relative = value === "1"
      else if (key === "Default") p.def = value === "1"
    }
  }
  profiles = profiles.filter(function(p) { return p.path !== "" })
  if (installDefault !== null && installDefault !== "") {
    for (var j = 0; j < profiles.length; j++)
      if (profiles[j].path === installDefault) return { path: installDefault, relative: profiles[j].relative }
    return { path: installDefault, relative: installDefault.charAt(0) !== "/" }
  }
  for (var k = 0; k < profiles.length; k++)
    if (profiles[k].def) return { path: profiles[k].path, relative: profiles[k].relative }
  return profiles.length ? { path: profiles[0].path, relative: profiles[0].relative } : null
}

// Firefox forks yt-dlp doesn't know by name, and where each keeps its
// profiles.ini (native, then Flatpak). Their cookies are read with
// --cookies-from-browser firefox:<profile dir>.
var FIREFOX_FORKS = {
  zen: ["$CONFIG/zen", "~/.zen", "~/.var/app/app.zen_browser.zen/.zen"],
  librewolf: ["$CONFIG/librewolf/librewolf", "~/.librewolf", "~/.var/app/io.gitlab.librewolf-community/.librewolf"],
  floorp: ["$CONFIG/floorp", "~/.floorp", "~/.var/app/one.ablaze.floorp/.floorp"],
  waterfox: ["$CONFIG/waterfox", "~/.waterfox", "~/.var/app/net.waterfox.waterfox/.waterfox"]
}

// The fork named by a cookies setting ("Zen" → "zen"), or "".
function forkOf(browser) {
  var name = String(browser || "").toLowerCase()
  return FIREFOX_FORKS.hasOwnProperty(name) ? name : ""
}

// Folders that may hold the fork's profiles.ini, in the order to try them.
function forkRoots(fork, home, configHome) {
  var roots = FIREFOX_FORKS[fork] || []
  return roots.map(function(r) {
    return r.replace(/^\$CONFIG/, configHome).replace(/^~/, home)
  })
}

// A profile dir from a fork's profiles.ini found in `root`, or "".
function forkProfileDir(ini, root) {
  var p = defaultProfile(ini)
  if (!p) return ""
  return p.relative ? root + "/" + p.path : p.path
}

// The --cookies-from-browser value. A Firefox fork becomes firefox:<profile
// dir>; without a profile the cookies are left out rather than failing.
// Anything else (firefox, chromium, "chrome+gnomekeyring:Profile 1", …) goes
// to yt-dlp as written.
function cookieArg(browser, forkDir) {
  if (!browser) return ""
  if (forkOf(browser)) return forkDir ? "firefox:" + forkDir : ""
  return browser
}

function maxHeight(preset) {
  var m = /^(\d+)p$/.exec(preset)
  return m ? parseInt(m[1], 10) : 0
}

// argv for one download, after the yt-dlp binary itself.
function downloadArgs(url, preset, s, cookies) {
  var a = ["--newline", "--no-colors", "--progress", "--continue", "--no-playlist", "--no-simulate"]
  a.push("--progress-template", PROGRESS_TEMPLATE)
  a.push("--progress-template", POSTPROCESS_TEMPLATE)
  a.push("--print", "before_dl:" + TITLE_PREFIX + "%(title)s")
  a.push("--print", "after_move:" + FILE_PREFIX + "%(filepath)s")
  a.push("-P", s.outputDir)
  a.push("-o", s.template)
  if (s.ffmpeg) a.push("--ffmpeg-location", s.ffmpeg)

  if (preset === "audio") {
    a.push("-f", "ba/b", "-x")
    if (s.audioFormat !== "original") a.push("--audio-format", s.audioFormat)
  } else {
    a.push("-f", "bv*+ba/b")
    var sort = s.container === "mp4" ? ["vcodec:h264", "acodec:aac"]
      : s.container === "webm" ? ["vcodec:vp9", "acodec:opus"] : []
    var h = maxHeight(preset)
    if (h > 0) sort.push("res:" + h)
    if (sort.length) a.push("-S", sort.join(","))
    a.push("--merge-output-format", s.container)
    if (s.subtitles) {
      a.push("--write-subs", "--embed-subs", "--sub-langs", s.subLangs)
      if (s.autoSubs) a.push("--write-auto-subs")
    }
  }

  a.push("--embed-metadata", "--embed-thumbnail", "--embed-chapters")
  if (cookies) a.push("--cookies-from-browser", cookies)
  if (s.rateLimit) a.push("-r", s.rateLimit)
  a.push("--", url)
  return a
}

function num(v) {
  return typeof v === "number" && isFinite(v) && v >= 0 ? v : null
}

function hasCodec(c) {
  return typeof c === "string" && c !== "" && c !== "none"
}

// One line of yt-dlp output, as { kind, ... }:
//   progress   { phase: video|audio|download, fraction, downloaded, total, speed, eta }
//   processing { name }
//   title      { text }
//   file       { path }
//   error      { text }     an "ERROR:" line
//   other      { text }
function parseLine(line) {
  line = String(line || "").replace(/[\r\n]+$/, "")
  if (line.indexOf(PROGRESS_PREFIX) === 0) {
    var raw = null
    try { raw = JSON.parse(line.slice(PROGRESS_PREFIX.length)) } catch (e) { raw = null }
    if (raw && typeof raw === "object") {
      var total = num(raw.total)
      if (total === null) total = num(raw.total_estimate)
      var downloaded = num(raw.downloaded)
      var fraction = total && downloaded !== null ? Math.min(1, downloaded / total) : null
      if (raw.status === "finished") fraction = 1
      var v = hasCodec(raw.vcodec), au = hasCodec(raw.acodec)
      return {
        kind: "progress",
        phase: v && au ? "download" : v ? "video" : au ? "audio" : "download",
        fraction: fraction,
        downloaded: downloaded,
        total: total,
        speed: num(raw.speed),
        eta: num(raw.eta)
      }
    }
  }
  if (line.indexOf(POSTPROCESS_PREFIX) === 0) {
    var pp = null
    try { pp = JSON.parse(line.slice(POSTPROCESS_PREFIX.length)) } catch (e) { pp = null }
    if (pp && typeof pp === "object" && pp.status === "started")
      return { kind: "processing", name: clip(String(pp.postprocessor || ""), 64) }
    return { kind: "other", text: "" }
  }
  if (line.indexOf(TITLE_PREFIX) === 0) return { kind: "title", text: clip(line.slice(TITLE_PREFIX.length), 300) }
  if (line.indexOf(FILE_PREFIX) === 0) return { kind: "file", path: line.slice(FILE_PREFIX.length) }
  if (line.indexOf("ERROR:") === 0) return { kind: "error", text: clip(line.slice(6).trim(), 400) }
  return { kind: "other", text: line }
}

function clip(s, max) {
  s = String(s).replace(/[\u0000-\u001f\u007f]/g, " ")
  return s.length > max ? s.slice(0, max - 1) + "…" : s
}

// Extractor-looking failures are usually fixed by a newer yt-dlp.
function looksLikeExtractorError(text) {
  return /unable to extract|unsupported url|extractor|nsig|signature|http error 403/i.test(String(text || ""))
}

// Text bound for notifications, whose body the daemon may read as markup.
function noMarkup(s) {
  return String(s || "").replace(/[<>&]/g, "")
}

function formatBytes(bytes, formatNumber) {
  if (bytes === null || bytes === undefined) return ""
  var units = ["B", "KiB", "MiB", "GiB", "TiB"]
  var i = 0
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++ }
  return formatNumber(bytes, i === 0 ? 0 : 1) + " " + units[i]
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined) return ""
  seconds = Math.round(seconds)
  var h = Math.floor(seconds / 3600)
  var m = Math.floor((seconds % 3600) / 60)
  var s = seconds % 60
  function two(n) { return n < 10 ? "0" + n : String(n) }
  return h > 0 ? h + ":" + two(m) + ":" + two(s) : m + ":" + two(s)
}

// Hostname of a URL, for a row whose title hasn't arrived yet.
function hostOf(url) {
  var m = /^https?:\/\/([^\/?#:]+)/i.exec(String(url || ""))
  return m ? m[1].replace(/^www\./, "") : ""
}

// Is a percentage in the bar worth showing: only while bytes are moving.
function barPercent(fraction) {
  if (fraction === null || fraction === undefined || fraction < 0) return -1
  return Math.floor(fraction * 100)
}
