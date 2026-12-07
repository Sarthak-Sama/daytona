# Liveshot: Step inside (Chrome extension)

Liveshot screenshots pasted into GitHub issues, Slack, Notion or docs are normally dead pixels. With this
extension, hovering one shows a **⚡ Step inside** pill. Click it and the screenshot is replaced *in place*,
at exactly the same size, by your own live copy of the captured app (`/embed/<id>?wake=1`). **✕ Back to image**
puts the original screenshot back.

It recognises:
- `<img src="…/api/captures/<id>/still">`
- any image wrapped in `<a href="…/s/<id>">`. This is the reliable signal on GitHub, which re-hosts images through its camo proxy.

If a site's Content-Security-Policy forbids framing other origins (`frame-src`), the extension puts the image
back and opens the full Bug Room (`/s/<id>`) in a new tab instead.

## Install (Load unpacked)
1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and choose this `extension/` folder.
3. Reload any page that shows a Liveshot screenshot, hover the image, and click **⚡ Step inside**.

## Configuring origins
By default only `http://localhost:4000` is recognised. To add a deployed Liveshot server, go to
`chrome://extensions` → Liveshot → **Details** → **Extension options**, enter one origin per line
(for example `https://liveshot.example.com`), click Save, and reload open tabs. Origins are stored in `chrome.storage.sync`.

## Without the extension
Nothing breaks. Liveshot shares screenshots as `[![bug](…/api/captures/<id>/still)](…/s/<id>)`, so clicking the
image opens the Bug Room, where the same screenshot wakes into a live copy on click.

## Try it locally
Open `http://localhost:4000/embed-test.html?id=<captureId>`. The page imitates a GitHub issue comment and
also contains a plain `<iframe>` embed, so you can check the embed without the extension.
