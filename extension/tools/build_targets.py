#!/usr/bin/env python3
"""Prepare browser-specific copies of the extension in extension/dist/.

Chrome/Edge use the Manifest V3 service worker (`background.service_worker`);
Firefox MV3 currently needs an event page (`background.scripts`).  This script
copies the extension twice and adjusts only the background declaration.  The
source files stay browser-neutral.
"""

from __future__ import annotations

import json
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")
ASSETS = [
    "catalog-core.js",
    "content.js",
    "page-bridge.js",
    "background.js",
    "popup.html",
    "popup.css",
    "popup.js",
]
ICONS = ["icon16.png", "icon32.png", "icon48.png", "icon128.png"]


def prepare(target: str, *, firefox: bool) -> str:
    out = os.path.join(DIST, target)
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(os.path.join(out, "icons"), exist_ok=True)
    manifest = json.load(open(os.path.join(ROOT, "manifest.json"), encoding="utf-8"))
    if firefox:
        manifest["background"] = {"scripts": ["background.js"]}
    else:
        manifest.pop("browser_specific_settings", None)
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    for name in ASSETS:
        shutil.copy2(os.path.join(ROOT, name), os.path.join(out, name))
    for name in ICONS:
        shutil.copy2(os.path.join(ROOT, "icons", name), os.path.join(out, "icons", name))
    shutil.copytree(os.path.join(ROOT, "vendor"), os.path.join(out, "vendor"))
    return out


def main() -> int:
    os.makedirs(DIST, exist_ok=True)
    print("Chrome/Edge:", prepare("chrome", firefox=False))
    print("Firefox:    ", prepare("firefox", firefox=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
