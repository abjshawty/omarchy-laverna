# omarchy-laverna

Download videos with [yt-dlp](https://github.com/yt-dlp/yt-dlp) from the
[Omarchy](https://omarchy.org) bar. Paste links, pick a quality, and they download one after the
other, with progress in the bar.

It works on its own. If the [Laverna](https://github.com/abjshawty/laverna) desktop app is also
installed, the widget falls back to Laverna's settings for anything you haven't set on the widget.

![The Laverna panel open from the bar, with one finished download and one in progress](preview.png)

## Requirements

- Omarchy
- `yt-dlp` and `ffmpeg` (`sudo pacman -S yt-dlp ffmpeg`)
- `wl-paste`, `xdg-open` and `omarchy-notification-send`, which ship with Omarchy

## Install

```sh
omarchy plugin add https://github.com/abjshawty/omarchy-laverna.git --enable
```

Update later with `omarchy plugin update abjshawty.laverna`.

## Remove

```sh
omarchy plugin remove abjshawty.laverna
```

This takes the widget off the bar and deletes the plugin folder. Your downloads and the Laverna
app's settings are left alone.

## Use

- **Left click** opens the panel: paste one or more links, choose Best / 1080p / 720p / Audio,
  press Enter.
- **Right click** queues the link on the clipboard without opening anything.
- **Middle click** opens the download folder.
- In the panel: Enter adds, Tab leaves the field, `p` pastes, `o` opens the folder, `c` clears
  finished downloads, Esc closes. Click a finished download to open it.
- IPC, for keybindings and scripts:

  ```sh
  omarchy-shell abjshawty.laverna add "https://youtu.be/…"
  omarchy-shell abjshawty.laverna paste      # queue the clipboard
  omarchy-shell abjshawty.laverna toggle     # open/close the panel
  omarchy-shell abjshawty.laverna status
  omarchy-shell abjshawty.laverna effectiveSettings
  ```

  For example, in `~/.config/hypr/bindings.conf`:

  ```
  bindd = SUPER ALT, D, Download clipboard link, exec, omarchy-shell abjshawty.laverna paste
  ```

## Settings

Set with `omarchy bar set abjshawty.laverna <key> <value>`. An empty value, or `laverna`, means
"use the Laverna app's setting if it has one, otherwise the default".

| Key | Values | Default without Laverna |
|---|---|---|
| `readLavernaSettings` | `true` / `false` | `true` (read `~/.config/laverna/settings.json` if present) |
| `outputDir` | a folder | `~/Videos` |
| `filenameTemplate` | a yt-dlp output template | `%(title)s [%(id)s].%(ext)s` |
| `quality` | `best` `2160p` `1440p` `1080p` `720p` `480p` `audio` | `best` |
| `container` | `mkv` `mp4` `webm` | `mkv` |
| `audioFormat` | `original` `mp3` `m4a` | `original` |
| `subtitles` | `on` / `off` | `off` |
| `subtitleLanguages` | e.g. `en,fr` | `en` |
| `autoCaptions` | `on` / `off` | `off` |
| `cookiesFromBrowser` | `firefox`, `chromium`, `brave`, `zen`, `librewolf`, … or `none` | none |
| `rateLimit` | e.g. `2M`, `500K` | none |
| `ytdlpPath` / `ffmpegPath` | absolute paths | from `PATH` |
| `notifications` | `true` / `false` | `true` |

`omarchy-shell abjshawty.laverna effectiveSettings` prints the settings in effect after the merge.

Cookies from your browser often get past YouTube's "Sign in to confirm you're not a bot".
yt-dlp knows brave, chrome, chromium, edge, firefox, opera, safari, vivaldi and whale, with
an optional keyring and profile (`chrome+gnomekeyring:Profile 1`). Firefox forks it doesn't know
by name (`zen`, `librewolf`, `floorp`, `waterfox`) are read as `firefox:<your default profile>`,
native or Flatpak. Any other browser can be given as `firefox:<profile dir>` or
`chromium:<profile dir>`, depending on which engine it's built on.

Every download embeds metadata, the thumbnail and chapters. A quality above what a video offers
falls back to its best. MP4 prefers H.264/AAC, which can cap quality; MKV takes any codec.

## Limits

- The queue lives in the shell's memory: restarting the shell drops it and stops the current
  download. Queue it again and yt-dlp resumes the partial file.
- Playlists download only the video in the link, not the whole list.
- Laverna's "extra yt-dlp args" and its download archive aren't used.

## Develop

`Model.js` holds the logic (link parsing, settings, yt-dlp arguments, output parsing) and mirrors
Laverna's `src-tauri/src/ytdlp/args.rs`. `Panel.qml` is the widget and panel.

```sh
node --test tests/
omarchy plugin validate .
omarchy agent look plugin .
```

Untrusted text (titles, URLs, errors) is only shown through `Text.PlainText`, every command runs
as an argv list without a shell, and the URL always comes after `--`.

## License

MIT
