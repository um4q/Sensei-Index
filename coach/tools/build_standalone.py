#!/usr/bin/env python3
"""Build dist/Coach-standalone.html: the whole app in ONE file, for opening without a web server.

Usage:  python3 tools/build_standalone.py        (from anywhere; uses only the standard library)

It inlines css/app.css (with the fonts as data URLs), the three scripts and the icons, and leaves out
the web manifest and the service worker (a single local file can't be installed or cached offline that
way). Data is still saved in the browser's local storage for that file.
"""
import base64
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT_DIR = os.path.join(ROOT, "dist")
OUT = os.path.join(OUT_DIR, "Coach-standalone.html")


def read(rel, mode="r"):
    with open(os.path.join(ROOT, rel), mode, **({} if "b" in mode else {"encoding": "utf-8"})) as f:
        return f.read()


def data_url(rel, mime):
    return "data:%s;base64,%s" % (mime, base64.b64encode(read(rel, "rb")).decode("ascii"))


def sub_once(pattern, repl, text, label):
    new, n = re.subn(pattern, lambda m: repl, text, count=1)
    if n != 1:
        sys.exit("build_standalone: could not find %s in index.html" % label)
    return new


def main():
    html = read("index.html")

    # styles, with fonts inlined
    css = read("css/app.css")
    css = re.sub(r"url\(\.\./fonts/([a-z0-9-]+\.woff2)\)",
                 lambda m: "url(%s)" % data_url("fonts/" + m.group(1), "font/woff2"), css)
    if "../fonts/" in css:
        sys.exit("build_standalone: a font reference was not inlined")
    html = sub_once(r'<link rel="stylesheet" href="css/app\.css">', "<style>\n%s\n</style>" % css, html, "the stylesheet link")

    # drop things that need separate files or a server
    html = re.sub(r'\s*<link rel="preload"[^>]*>', "", html)
    html = sub_once(r'\s*<link rel="manifest"[^>]*>', "", html, "the manifest link")

    # icons
    for rel in ("icons/favicon-32.png", "icons/favicon-16.png", "icons/apple-touch-icon.png"):
        html = sub_once(r'href="%s"' % re.escape(rel), 'href="%s"' % data_url(rel, "image/png"), html, rel)

    # scripts
    for rel in ("js/logic.js", "js/store.js", "js/app.js"):
        js = read(rel).replace("</script", "<\\/script")
        html = sub_once(r'<script src="%s"></script>' % re.escape(rel), "<script>\n%s\n</script>" % js, html, rel)

    # mark the file so the app skips service-worker registration
    html = sub_once(r'<html lang="en">', '<html lang="en" data-standalone-file="">', html, "the <html> tag")

    markup = re.sub(r"<script>.*?</script>|<style>.*?</style>", "", html, flags=re.S)
    leftovers = re.findall(r'(?:src|href)="(?!data:|#)([^"]+)"', markup)
    if leftovers:
        sys.exit("build_standalone: unresolved references: %s" % ", ".join(leftovers))

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(html)
    print("wrote %s (%d KB)" % (os.path.relpath(OUT, ROOT), (len(html.encode("utf-8")) + 1023) // 1024))


if __name__ == "__main__":
    main()
