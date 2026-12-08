"""Read an Instagram post's caption with yt-dlp (internal Vercel Python service).

The Node API calls this service (its address comes from the YTDLP_SERVICE_URL binding
in vercel.json) with the post URL. It returns the caption, the
author's username and the post's comments, without downloading any video.
Only the app's own server may call it: the X-Internal-Key header must match a hash
of the Anthropic key, which both functions can read.
"""

import hashlib
import hmac
import os
from urllib.parse import urlparse

import yt_dlp
from flask import Flask, jsonify, request
from yt_dlp.networking.impersonate import ImpersonateTarget

ALLOWED_HOSTS = ("instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am")


def internal_key():
    secret = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if not secret:
        return ""
    return hashlib.sha256(f"steins-kitchen-ytdlp:{secret}".encode()).hexdigest()


def slim(info):
    def comments(item):
        return [
            {"author": c.get("author"), "text": c.get("text")}
            for c in (item.get("comments") or [])
            if isinstance(c, dict) and c.get("text")
        ]

    return {
        "description": info.get("description"),
        "channel": info.get("channel"),
        "comments": comments(info),
        "entries": [
            {"description": e.get("description"), "comments": comments(e)}
            for e in (info.get("entries") or [])
            if isinstance(e, dict)
        ],
    }


def read_post(url):
    options = {
        "skip_download": True,
        "quiet": True,
        "no_warnings": True,
        "ignore_no_formats_error": True,
        "noplaylist": True,
        "cachedir": False,
        "impersonate": ImpersonateTarget("chrome"),
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=False)
        return slim(ydl.sanitize_info(info))


app = Flask(__name__)


@app.route("/", defaults={"path": ""}, methods=["POST"])
@app.route("/<path:path>", methods=["POST"])
def read(path):
    expected = internal_key()
    given = request.headers.get("X-Internal-Key", "")
    if not expected or not hmac.compare_digest(given, expected):
        return jsonify(error="forbidden"), 403
    body = request.get_json(silent=True) or {}
    url = body.get("url", "") if isinstance(body, dict) else ""
    if urlparse(url).hostname not in ALLOWED_HOSTS:
        return jsonify(error="only Instagram links"), 400
    try:
        return jsonify(read_post(url))
    except Exception as err:  # yt-dlp raises many error types
        return jsonify(error=str(err).splitlines()[-1][:300]), 502
