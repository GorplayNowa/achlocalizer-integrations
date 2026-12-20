#!/usr/bin/env python3
"""Behavioural checks for millennium/backend/*.lua using lupa (optional).

Usage:
    pip install lupa
    python millennium/tests/check_backend.py

Uses tests/mocks/*.lua as stand-ins for Millennium's logger, json, millennium
and http modules: config defaults, config change -> frontend reloadConfig,
fetchText JSON contract, and the hooking patch against the real Steam UI chunk
when Steam is installed.
"""

from __future__ import annotations

import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOCKS = os.path.join(ROOT, "tests", "mocks")


def _lua_path(*dirs: str) -> str:
    return ";".join(os.path.join(d, "?.lua").replace("\\", "/") for d in dirs)


def check_lua() -> None:
    import lupa

    lua = lupa.LuaRuntime(unpack_returned_tuples=True)
    lua.execute("TEST_STATE = { frontend_calls = {}, http_calls = {} }")
    lua.globals().package.path = _lua_path(MOCKS, ROOT, os.path.join(ROOT, "backend"))
    plugin = lua.execute('return dofile("backend/main.lua")')
    assert plugin is not None, "backend/main.lua returned nil"
    plugin.on_load()
    assert lua.globals().TEST_STATE.ready == 1
    cfg = json.loads(lua.globals().getConfigJson())
    assert cfg["enabled"] is True and cfg["language"] == "russian", cfg
    assert cfg["catalogUrl"].endswith("/v2/index.json")

    # Frontend is not loaded yet -> config change must not call frontend.
    lua.execute('require("millennium").test_change("language", "russian")')
    assert len(lua.globals().TEST_STATE.frontend_calls) == 0
    plugin.on_frontend_loaded()
    calls = lua.globals().TEST_STATE.frontend_calls
    assert len(calls) == 1 and calls[1].name == "reloadConfig", calls
    assert calls[1].params[2] == "russian", list(calls[1].params.values())
    lua.execute('require("millennium").test_change("enabled", false)')
    calls = lua.globals().TEST_STATE.frontend_calls
    assert len(calls) == 2 and calls[2].params[1] is False, calls
    assert json.loads(lua.globals().getConfigJson())["enabled"] is False

    ok = json.loads(lua.globals().fetchText("https://example.test/index.json"))
    assert ok["ok"] is True and ok["text"] == '{"ok":true}', ok
    assert lua.globals().TEST_STATE.http_calls[1].url == "https://example.test/index.json"
    bad = json.loads(lua.globals().fetchText("file:///etc/passwd"))
    assert bad["ok"] is False
    failed = json.loads(lua.globals().fetchText("https://example.test/fail"))
    assert failed["ok"] is False and "network" in failed["error"], failed
    nf = json.loads(lua.globals().fetchText("https://example.test/404"))
    assert nf["ok"] is False and "404" in nf["error"], nf

    patches = plugin.patches
    assert patches is not None and len(patches) == 2
    for i in range(1, 3):
        patch = patches[i]
        assert "translateSteamSchema" in patch.transforms[1].replace
        assert patch.file == r"chunk~[0-9a-f]+\.js"
    plugin.on_unload()
    print("Lua backend checks: OK")


def check_patch_on_real_chunk() -> None:
    chunk_dir = r"C:\Program Files (x86)\Steam\steamui"
    if not os.path.isdir(chunk_dir):
        print("Steam UI chunk check skipped: Steam not found")
        return
    target = None
    for name in sorted(os.listdir(chunk_dir)):
        if not re.match(r"chunk~[0-9a-f]+\.js$", name):
            continue
        p = os.path.join(chunk_dir, name)
        try:
            text = open(p, encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        if "api_name:e.internal_name" in text and "schema_version" in text:
            target = (p, text)
            break
    if not target:
        print("Steam UI chunk check skipped: achievement parser pattern not found (Steam updated?)")
        return
    path, text = target
    # Equivalent of the RE2 patterns from backend/main.lua (Python re is a superset here).
    # Two parsers: main UI (language var, schema_hash:r.Body()...) and second parser (language:g.LANGUAGE, schema_hash:0).
    find1 = re.compile(r"\{appid:\w+,language:\w+,groups:Object\.values\([^}]*\}")
    match1 = re.compile(r"(\{appid:(\w+),language:(\w+),groups:Object\.values\([^}]*\})")
    find2 = re.compile(r"\{appid:\w+,language:[\w.]+,groups:Object\.values\([^}]*schema_hash:0,schema_version:[^}]*\}")
    match2 = re.compile(r"(\{appid:(\w+),language:([\w.]+),groups:Object\.values\([^}]*schema_hash:0,schema_version:[^}]*\})")
    m1 = find1.search(text)
    m2 = find2.search(text)
    assert m1 and m2, "find patterns must match both parsers"
    assert m1.start() != m2.start(), "patches should target different parsers"
    patched = text
    for m, match_re in sorted([(m1, match1), (m2, match2)], key=lambda item: -item[0].start()):
        assert "groups:[]" not in m.group(0), "must not patch the early-return branch"
        mm = match_re.search(m.group(0))
        assert mm, "transform match failed"
        replacement = (
            "#{{self}}?.translateSteamSchema?.("
            + mm.group(2)
            + ","
            + mm.group(3)
            + ","
            + mm.group(1)
            + ")??"
            + mm.group(1)
        )
        patched = patched[: m.start()] + replacement + patched[m.end() :]
    assert patched.count("#{{self}}?.translateSteamSchema?.(") == 2
    assert "groups:Object.values(i)" in patched and "groups:Object.values(r)" in patched
    print(f"Steam UI chunk patch check: OK ({os.path.basename(path)}; 2 parsers patched)")


if __name__ == "__main__":
    try:
        import lupa  # noqa: F401
    except ImportError:
        print("lupa is not installed; skipping Lua execution checks", file=sys.stderr)
    else:
        check_lua()
    check_patch_on_real_chunk()
