import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Laverna in the bar: paste video links, pick a quality, and yt-dlp downloads
// them one after the other. Settings come from the widget's own entry in
// shell.json (the manifest's schema), and anything left empty there falls back
// to the Laverna app's ~/.config/laverna/settings.json when it exists, so the
// bar and the app download the same way. Laverna itself isn't needed.
//
// Left click opens the panel, right click queues the link on the clipboard,
// middle click opens the output folder. The queue lives in the shell's memory
// only; a shell restart stops the current download (yt-dlp resumes it with
// --continue when it is queued again).
Panel {
  id: root
  moduleName: "abjshawty.laverna"
  ipcTarget: "abjshawty.laverna"
  manageIpc: false

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string configHome: Quickshell.env("XDG_CONFIG_HOME") || (home + "/.config")

  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color urgent: bar ? bar.urgent : Commons.Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  // ---- settings ------------------------------------------------------------

  property string lavernaText: ""
  readonly property var dl: Model.mergeSettings(lavernaText, root.settings, home)
  property string preset: dl.preset
  property bool presetTouched: false

  FileView {
    path: root.configHome + "/laverna/settings.json"
    watchChanges: true
    printErrors: false
    onLoaded: root.lavernaText = text()
    onLoadFailed: root.lavernaText = ""
    onFileChanged: reload()
  }

  onDlChanged: if (!presetTouched) preset = dl.preset

  // Firefox forks (Zen, LibreWolf, Floorp, Waterfox) aren't browsers yt-dlp
  // knows: their cookies are read as firefox:<profile>. Walk the fork's
  // candidate folders until one has a profiles.ini.
  readonly property string cookieFork: Model.forkOf(dl.cookies)
  readonly property var forkRoots: Model.forkRoots(cookieFork, home, configHome)
  property int forkRootIndex: 0
  property string forkDir: ""
  onForkRootsChanged: { forkDir = ""; forkRootIndex = 0 }

  FileView {
    path: root.forkRootIndex < root.forkRoots.length ? root.forkRoots[root.forkRootIndex] + "/profiles.ini" : ""
    printErrors: false
    onLoaded: root.forkDir = Model.forkProfileDir(text(), root.forkRoots[root.forkRootIndex])
    onLoadFailed: if (root.forkRootIndex < root.forkRoots.length) root.forkRootIndex++
  }

  readonly property var presetOptions: [
    { value: "best", label: strings.t("preset.best") },
    { value: "1080p", label: "1080p" },
    { value: "720p", label: "720p" },
    { value: "audio", label: strings.t("preset.audio") }
  ]

  // ---- queue ---------------------------------------------------------------
  //
  // status: queued | downloading | processing | done | failed | cancelled

  ListModel { id: queue }
  property int nextId: 1
  property int currentRow: -1
  property bool cancelling: false
  property string lastError: ""
  property string flash: ""

  readonly property int pendingCount: countWhere(["queued", "downloading", "processing"])
  readonly property int finishedCount: countWhere(["done", "failed", "cancelled"])
  property real currentFraction: -1
  readonly property bool busy: currentRow >= 0

  // ListModel changes don't re-run bindings by themselves; this counter does.
  property int revision: 0

  function countWhere(statuses) {
    revision
    var n = 0
    for (var i = 0; i < queue.count; i++)
      if (statuses.indexOf(queue.get(i).status) !== -1) n++
    return n
  }

  function addText(text) {
    var urls = Model.splitUrls(text)
    if (urls.length === 0) {
      flash = strings.t("flash.noLinks")
      return 0
    }
    for (var i = 0; i < urls.length; i++) {
      queue.append({
        itemId: nextId++,
        url: urls[i],
        title: "",
        preset: preset,
        status: "queued",
        phase: "",
        fraction: -1,
        downloaded: -1,
        total: -1,
        speed: -1,
        eta: -1,
        error: "",
        file: ""
      })
    }
    flash = strings.tn("flash.added", urls.length).arg(Commons.I18n.formatNumber(urls.length))
    revision++
    Qt.callLater(startNext)
    return urls.length
  }

  function rowOf(itemId) {
    for (var i = 0; i < queue.count; i++) if (queue.get(i).itemId === itemId) return i
    return -1
  }

  function startNext() {
    if (busy || downloader.running) return
    for (var i = 0; i < queue.count; i++) {
      var item = queue.get(i)
      if (item.status !== "queued") continue
      currentRow = i
      cancelling = false
      lastError = ""
      currentFraction = -1
      queue.setProperty(i, "status", "downloading")
      queue.setProperty(i, "error", "")
      revision++
      var args = Model.downloadArgs(item.url, item.preset, dl, Model.cookieArg(dl.cookies, forkDir))
      downloader.command = [dl.ytdlp].concat(args)
      downloader.running = true
      return
    }
  }

  function onLine(line) {
    var row = currentRow
    if (row < 0 || row >= queue.count) return
    var e = Model.parseLine(line)
    if (e.kind === "progress") {
      queue.setProperty(row, "phase", e.phase)
      queue.setProperty(row, "fraction", e.fraction === null ? -1 : e.fraction)
      queue.setProperty(row, "downloaded", e.downloaded === null ? -1 : e.downloaded)
      queue.setProperty(row, "total", e.total === null ? -1 : e.total)
      queue.setProperty(row, "speed", e.speed === null ? -1 : e.speed)
      queue.setProperty(row, "eta", e.eta === null ? -1 : e.eta)
      if (queue.get(row).status !== "downloading") queue.setProperty(row, "status", "downloading")
      currentFraction = e.fraction === null ? -1 : e.fraction
    } else if (e.kind === "processing") {
      queue.setProperty(row, "status", "processing")
      queue.setProperty(row, "phase", e.name)
      currentFraction = -1
      revision++
    } else if (e.kind === "title") {
      queue.setProperty(row, "title", e.text)
    } else if (e.kind === "file") {
      queue.setProperty(row, "file", e.path)
    } else if (e.kind === "error") {
      lastError = e.text
    }
  }

  function finish(exitCode) {
    var row = currentRow
    currentRow = -1
    currentFraction = -1
    if (row >= 0 && row < queue.count) {
      var item = queue.get(row)
      var name = item.title || Model.hostOf(item.url)
      if (cancelling) {
        queue.setProperty(row, "status", "cancelled")
      } else if (exitCode === 0) {
        queue.setProperty(row, "status", "done")
        queue.setProperty(row, "fraction", 1)
        notify(strings.t("notify.done"), name, false)
      } else {
        var err = lastError || strings.t("error.exit").arg(exitCode)
        if (Model.looksLikeExtractorError(err)) err += " — " + strings.t("error.updateHint")
        queue.setProperty(row, "status", "failed")
        queue.setProperty(row, "error", err)
        notify(strings.t("notify.failed"), name, true)
      }
    }
    cancelling = false
    revision++
    Qt.callLater(startNext)
  }

  function cancel(itemId) {
    var row = rowOf(itemId)
    if (row < 0) return
    if (row === currentRow) {
      cancelling = true
      downloader.running = false
    } else if (queue.get(row).status === "queued") {
      queue.setProperty(row, "status", "cancelled")
      revision++
    }
  }

  function retry(itemId) {
    var row = rowOf(itemId)
    if (row < 0) return
    var s = queue.get(row).status
    if (s !== "failed" && s !== "cancelled") return
    queue.setProperty(row, "status", "queued")
    queue.setProperty(row, "error", "")
    queue.setProperty(row, "fraction", -1)
    revision++
    Qt.callLater(startNext)
  }

  function remove(itemId) {
    var row = rowOf(itemId)
    if (row < 0 || row === currentRow) return
    queue.remove(row)
    if (currentRow > row) currentRow--
    revision++
  }

  function clearFinished() {
    for (var i = queue.count - 1; i >= 0; i--) {
      var s = queue.get(i).status
      if ((s === "done" || s === "failed" || s === "cancelled") && i !== currentRow) {
        queue.remove(i)
        if (currentRow > i) currentRow--
      }
    }
    revision++
  }

  function openFile(path) {
    if (path) Quickshell.execDetached(["xdg-open", path])
  }
  function openFolder() {
    // The folder rides in as $1, never spliced into the script.
    Quickshell.execDetached(["sh", "-c", "mkdir -p -- \"$1\" && exec xdg-open \"$1\"", "sh", dl.outputDir])
  }

  function pasteClipboard() {
    clipboard.running = false
    clipboard.running = true
  }

  // Title and body go in as argv, never through a shell; markup is stripped
  // because the notification daemon may render the body as rich text.
  function notify(headline, body, failed) {
    if (!dl.notifications) return
    Quickshell.execDetached(["omarchy-notification-send", "--app-name", "Laverna", "-g", failed ? "\u{F0028}" : "\u{F01DA}",
      "-u", failed ? "normal" : "low", Model.noMarkup(headline), Model.noMarkup(body).replace(/^-+\s*/, "")])
  }

  Process {
    id: downloader
    stdout: SplitParser { onRead: function(line) { root.onLine(line) } }
    stderr: SplitParser { onRead: function(line) { root.onLine(line) } }
    onExited: function(exitCode) { root.finish(exitCode) }
  }

  // A yt-dlp that can't be started never exits either; this catches it.
  Timer {
    id: startWatch
    interval: 1500
    running: root.busy && !downloader.running
    onTriggered: if (root.busy && !downloader.running) {
      root.lastError = strings.t("error.missing").arg(root.dl.ytdlp)
      root.finish(127)
    }
  }

  Process {
    id: clipboard
    command: ["wl-paste", "--no-newline", "--type", "text"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var text = String(this.text || "")
        if (text.length > 64 * 1024) text = text.slice(0, 64 * 1024)
        if (root.addText(text) > 0 && !root.opened) root.notify(root.flash, "", false)
      }
    }
  }


  // ---- IPC -----------------------------------------------------------------

  ShellIpc {
    target: root.ipcTarget
    function open(): void { root.open() }
    function close(): void { root.close() }
    function show(): void { root.open() }
    function hide(): void { root.close() }
    function toggle(): void { root.toggle() }
    function add(urls: string): string { return String(root.addText(urls)) }
    function paste(): void { root.pasteClipboard() }
    // The settings in effect after merging, for checking a shell.json change.
    function effectiveSettings(): string { return JSON.stringify({ widget: root.settings, effective: root.dl, preset: root.preset, cookieArg: Model.cookieArg(root.dl.cookies, root.forkDir) }) }
    function status(): string {
      return root.busy ? "downloading " + root.pendingCount : root.pendingCount > 0 ? "queued " + root.pendingCount : "idle"
    }
  }

  // ---- bar button ----------------------------------------------------------

  readonly property int percent: Model.barPercent(currentFraction)
  readonly property string barText: {
    var icon = "\u{F01DA}"
    if (vertical || !busy) return icon
    return percent >= 0 ? icon + " " + strings.t("bar.percent").arg(Commons.I18n.formatNumber(percent)) : icon + " …"
  }
  readonly property bool vertical: bar ? bar.vertical : false

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  onOpenedChanged: if (opened) {
    flash = ""
    Qt.callLater(function() { if (panel.loadedContent) panel.loadedContent.focusField() })
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.barText
    tooltipText: root.busy
      ? strings.tn("tooltip.busy", root.pendingCount).arg(Commons.I18n.formatNumber(root.pendingCount))
      : strings.t("tooltip.idle")
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) root.pasteClipboard()
      else if (mouseButton === Qt.MiddleButton) root.openFolder()
      else root.toggle()
    }
  }

  // ---- panel ---------------------------------------------------------------

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(440))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight, Style.space(600))

    content: PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      implicitHeight: column.implicitHeight
      blocked: urlField.activeFocus
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(t) {
        if (t === "p" || t === "v") root.pasteClipboard()
        else if (t === "o") root.openFolder()
        else if (t === "c") root.clearFinished()
        else if (t === "i" || t === "a") urlField.forceActiveFocus()
      }

      function focusField() { urlField.forceActiveFocus() }

      Column {
        id: column
        width: parent.width
        spacing: Style.space(12)

        PanelHero {
          width: parent.width
          title: strings.t("title")
          meta: root.busy
            ? strings.tn("hero.busy", root.pendingCount).arg(Commons.I18n.formatNumber(root.pendingCount))
            : root.pendingCount > 0 ? strings.t("hero.waiting") : strings.t("hero.idle")
          foreground: root.foreground
          fontFamily: root.fontFamily
          iconComponent: Component {
            Text {
              text: "\u{F01DA}"
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.display
            }
          }
        }

        RowLayout {
          width: parent.width
          spacing: Style.space(8)

          TextField {
            id: urlField
            Layout.fillWidth: true
            placeholderText: strings.t("field.placeholder")
            foreground: root.foreground
            Keys.onEscapePressed: function(event) {
              if (urlField.text !== "") urlField.text = ""
              else root.close()
              event.accepted = true
            }
            Keys.onTabPressed: function(event) { keyCatcher.forceActiveFocus(); event.accepted = true }
            onAccepted: if (root.addText(text) > 0) text = ""
          }

          PanelActionButton {
            iconText: "\u{F0192}"
            tooltipText: strings.t("action.paste")
            foreground: root.foreground
            fontFamily: root.fontFamily
            onClicked: root.pasteClipboard()
          }

          Button {
            text: strings.t("action.add")
            iconText: "\u{F01DA}"
            bordered: true
            foreground: root.foreground
            fontFamily: root.fontFamily
            enabled: urlField.text.trim() !== ""
            onClicked: if (root.addText(urlField.text) > 0) urlField.text = ""
          }
        }

        RowLayout {
          width: parent.width
          spacing: Style.space(8)

          ButtonGroup {
            options: root.presetOptions
            value: root.preset
            foreground: root.foreground
            fontFamily: root.fontFamily
            fontSize: Style.font.bodySmall
            focusable: false
            onChanged: function(v) { root.preset = v; root.presetTouched = true }
          }

          Item { Layout.fillWidth: true; height: 1 }

          Text {
            textFormat: Text.PlainText
            text: root.flash
            visible: root.flash !== ""
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            elide: Text.ElideRight
            Layout.maximumWidth: Style.space(140)
          }
        }

        PanelSeparator { foreground: root.foreground }

        RowLayout {
          width: parent.width
          spacing: Style.space(6)

          PanelSectionHeader {
            text: strings.t("section.queue")
            foreground: root.foreground
            fontFamily: root.fontFamily
            Layout.fillWidth: true
          }

          PanelActionButton {
            iconText: "\u{F0770}"
            tooltipText: strings.t("action.openFolder")
            foreground: root.foreground
            fontFamily: root.fontFamily
            fontSize: Style.font.body
            onClicked: root.openFolder()
          }

          PanelActionButton {
            visible: root.finishedCount > 0
            iconText: "\u{F05E9}"
            tooltipText: strings.t("action.clear")
            foreground: root.foreground
            fontFamily: root.fontFamily
            fontSize: Style.font.body
            onClicked: root.clearFinished()
          }
        }

        Text {
          visible: queue.count === 0
          width: parent.width
          textFormat: Text.PlainText
          text: strings.t("queue.empty")
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
          horizontalAlignment: Text.AlignHCenter
          wrapMode: Text.WordWrap
        }

        Flickable {
          id: list
          visible: queue.count > 0
          width: parent.width
          height: Math.min(rows.implicitHeight, Style.space(360))
          contentWidth: width
          contentHeight: rows.implicitHeight
          clip: true
          boundsBehavior: Flickable.StopAtBounds
          interactive: contentHeight > height
          ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

          Column {
            id: rows
            width: list.width
            spacing: Style.space(6)

            Repeater {
              model: queue
              QueueRow { width: rows.width }
            }
          }
        }

        Text {
          width: parent.width
          textFormat: Text.PlainText
          text: strings.t("footer.keys")
          color: root.dim
          opacity: 0.7
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          wrapMode: Text.WordWrap
        }
      }
    }
  }

  component QueueRow: CursorSurface {
    id: row
    required property int itemId
    required property string url
    required property string title
    required property string preset
    required property string status
    required property string phase
    required property real fraction
    required property real downloaded
    required property real total
    required property real speed
    required property real eta
    required property string error
    required property string file

    readonly property bool active: status === "downloading" || status === "processing"
    readonly property bool failed: status === "failed"

    foreground: root.foreground
    hasCursor: hover.containsMouse
    implicitHeight: body.implicitHeight + Style.space(12)

    function statusText() {
      if (status === "queued") return strings.t("status.queued")
      if (status === "processing") return strings.t("status.processing").arg(phase)
      if (status === "done") return strings.t("status.done")
      if (status === "cancelled") return strings.t("status.cancelled")
      if (status === "failed") return error
      var parts = []
      if (fraction >= 0) parts.push(strings.t("bar.percent").arg(Commons.I18n.formatNumber(Math.floor(fraction * 100))))
      if (total >= 0) parts.push(Model.formatBytes(total, Commons.I18n.formatNumber))
      if (speed >= 0) parts.push(Model.formatBytes(speed, Commons.I18n.formatNumber) + "/s")
      if (eta >= 0) parts.push(Model.formatEta(eta))
      return parts.length ? parts.join(" · ") : strings.t("status.starting")
    }

    MouseArea {
      id: hover
      anchors.fill: parent
      hoverEnabled: true
      acceptedButtons: Qt.LeftButton
      cursorShape: row.status === "done" && row.file !== "" ? Qt.PointingHandCursor : Qt.ArrowCursor
      onClicked: if (row.status === "done") root.openFile(row.file)
    }

    RowLayout {
      id: body
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      anchors.leftMargin: Style.space(10)
      anchors.rightMargin: Style.space(6)
      spacing: Style.space(8)

      Text {
        textFormat: Text.PlainText
        text: row.status === "done" ? "\u{F05E0}"
          : row.failed ? "\u{F0028}"
          : row.status === "cancelled" ? "\u{F073A}"
          : row.preset === "audio" ? "\u{F075A}" : "\u{F01DA}"
        color: row.failed ? root.urgent : root.foreground
        opacity: row.status === "queued" || row.status === "cancelled" ? 0.5 : 1
        font.family: root.fontFamily
        font.pixelSize: Style.font.icon
        Layout.alignment: Qt.AlignVCenter
      }

      ColumnLayout {
        Layout.fillWidth: true
        spacing: Style.space(3)

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: row.title !== "" ? row.title : row.url
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
          elide: Text.ElideRight
        }

        Rectangle {
          visible: row.active
          Layout.fillWidth: true
          Layout.preferredHeight: Math.max(Style.space(3), 3)
          radius: height / 2
          color: Qt.alpha(root.foreground, 0.15)

          Rectangle {
            width: row.status === "processing" || row.fraction < 0 ? parent.width : Math.max(parent.height, parent.width * row.fraction)
            height: parent.height
            radius: height / 2
            color: root.foreground
            opacity: row.status === "processing" || row.fraction < 0 ? 0.35 : 1
            Behavior on width {
              NumberAnimation { duration: Style.duration(160); easing.type: Easing.Bezier; easing.bezierCurve: Style.easeOut }
            }
          }
        }

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: row.statusText()
          color: row.failed ? root.urgent : root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          elide: row.failed ? Text.ElideNone : Text.ElideRight
          wrapMode: row.failed ? Text.WordWrap : Text.NoWrap
          maximumLineCount: 3
        }
      }

      PanelActionButton {
        visible: row.failed || row.status === "cancelled"
        iconText: "\u{F0450}"
        tooltipText: strings.t("action.retry")
        foreground: root.foreground
        fontFamily: root.fontFamily
        fontSize: Style.font.body
        onClicked: root.retry(row.itemId)
      }

      PanelActionButton {
        visible: row.status === "done" && row.file !== ""
        iconText: "\u{F040A}"
        tooltipText: strings.t("action.open")
        foreground: root.foreground
        fontFamily: root.fontFamily
        fontSize: Style.font.body
        onClicked: root.openFile(row.file)
      }

      PanelActionButton {
        iconText: "\u{F0156}"
        tooltipText: row.active || row.status === "queued" ? strings.t("action.cancel") : strings.t("action.remove")
        foreground: root.foreground
        fontFamily: root.fontFamily
        fontSize: Style.font.body
        onClicked: {
          if (row.active || row.status === "queued") root.cancel(row.itemId)
          else root.remove(row.itemId)
        }
      }
    }
  }
}
