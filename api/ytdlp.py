"""Read an Instagram post's caption with yt-dlp (Vercel Python function).

The Node API calls this at /api/ytdlp with the post URL. It returns the caption, the
author's username and the post's comments, without downloading any video.
Only the app's own server may call it: the X-Internal-Key header must match a hash
of the Anthropic key, which both functions can read.
"""

import hashlib
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse

import yt_dlp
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


class handler(BaseHTTPRequestHandler):
    def _send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        expected = internal_key()
        given = self.headers.get("X-Internal-Key", "")
        if not expected or not hmac.compare_digest(given, expected):
            return self._send(403, {"error": "forbidden"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            url = json.loads(self.rfile.read(length) or b"{}").get("url", "")
        except (ValueError, json.JSONDecodeError):
            return self._send(400, {"error": "bad request"})
        if urlparse(url).hostname not in ALLOWED_HOSTS:
            return self._send(400, {"error": "only Instagram links"})
        try:
            return self._send(200, read_post(url))
        except Exception as err:  # yt-dlp raises many error types
            return self._send(502, {"error": str(err).splitlines()[-1][:300]})
