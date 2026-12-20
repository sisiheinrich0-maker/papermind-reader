"""Standalone HTTP Web UI & Tool Bridge for PaperMind AI Reader.

Allows PaperMind to run in ANY desktop browser alongside ANY AI Agent
(Claude Desktop, Claude Code, Cursor, Windsurf, Kimi, Cherry Studio, WorkBuddy, etc.)
while sharing the exact same SQLite library, highlights, vocabulary, and Obsidian sync.
"""

from __future__ import annotations

import argparse
import inspect
import json
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse


def create_http_handler(
    html_path: Path,
    tool_registry: dict[str, Callable[..., Any]],
) -> type[BaseHTTPRequestHandler]:
    class ReaderHttpHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Keep stderr clean so stdio MCP transport is never polluted
            pass

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _send_html(self, html_text: str) -> None:
            raw = html_text.encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path in {"/", "/index.html", "/app.html"}:
                if html_path.exists():
                    self._send_html(html_path.read_text(encoding="utf-8"))
                else:
                    self._send_html(
                        "<!doctype html><html><body style='font-family:sans-serif;padding:24px'>"
                        "<h3>PaperMind UI 尚未构建</h3>"
                        f"<p>请先在 web/ 目录执行 npm run build（缺少 {html_path}）。</p>"
                        "</body></html>"
                    )
                return

            if parsed.path == "/api/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "mode": "http-bridge",
                        "tools": sorted(tool_registry.keys()),
                    },
                )
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Not found: {parsed.path}"})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if not parsed.path.startswith("/api/tool/"):
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint: {parsed.path}"})
                return

            tool_name = parsed.path[len("/api/tool/") :].strip("/")
            fn = tool_registry.get(tool_name)
            if fn is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown tool: {tool_name}"})
                return

            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            raw_body = self.rfile.read(length) if length > 0 else b"{}"
            try:
                args = json.loads(raw_body.decode("utf-8") or "{}")
                if not isinstance(args, dict):
                    args = {}
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Invalid JSON body: {exc}"})
                return

            # Filter arguments to accepted parameters (ignoring None/unknown optional keys safely)
            sig = inspect.signature(fn)
            filtered_args: dict[str, Any] = {}
            for k, v in args.items():
                if k in sig.parameters:
                    filtered_args[k] = v

            try:
                result = fn(**filtered_args)
                structured = getattr(result, "structured_content", None) or {}
                is_err = bool(getattr(result, "is_error", False))
                content = getattr(result, "content", None) or []
                first_text = ""
                if content and hasattr(content[0], "text"):
                    first_text = str(content[0].text)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "isError": is_err,
                        "text": first_text,
                        "structuredContent": structured,
                    },
                )
            except Exception as exc:
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "isError": True,
                        "text": f"Error: {exc}",
                        "structuredContent": {"error": str(exc)},
                    },
                )

    return ReaderHttpHandler


def start_web_server_background(
    *,
    html_path: Path,
    tool_registry: dict[str, Callable[..., Any]],
    host: str = "127.0.0.1",
    port: int = 18420,
) -> tuple[ThreadingHTTPServer, str] | None:
    """Start the HTTP bridge in a daemon thread; returns (server, url) or None if port unavailable."""
    handler_cls = create_http_handler(html_path, tool_registry)
    for candidate_port in range(port, port + 10):
        try:
            httpd = ThreadingHTTPServer((host, candidate_port), handler_cls)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            return httpd, f"http://{host}:{candidate_port}"
        except OSError:
            continue
    return None


def main_cli() -> None:
    parser = argparse.ArgumentParser(description="PaperMind Standalone Web Reader Server")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=18420, help="Bind port (default: 18420)")
    parser.add_argument("--data-dir", default=None, help="Persistent data directory")
    parser.add_argument("--html", default=None, help="Path to built dist/app.html")
    parser.add_argument("--open", action="store_true", help="Open browser automatically")
    args = parser.parse_args()

    # Forward data-dir / html to main module before import
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    orig_argv = sys.argv[:]
    main_argv = ["main.py"]
    if args.data_dir:
        main_argv += ["--data-dir", args.data_dir]
    if args.html:
        main_argv += ["--html", args.html]
    sys.argv = main_argv
    try:
        import main as reader_main
    finally:
        sys.argv = orig_argv

    registry = reader_main.get_http_tool_registry()
    handler_cls = create_http_handler(reader_main.HTML_PATH, registry)
    httpd = ThreadingHTTPServer((args.host, args.port), handler_cls)
    url = f"http://{args.host}:{args.port}"
    print(f"PaperMind AI Reader Web UI running at {url}")
    print(f"Data directory: {reader_main.STORAGE.data_dir}")
    print("Press Ctrl+C to stop.")
    if args.open:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down PaperMind Web Server.")
        httpd.shutdown()


if __name__ == "__main__":
    main_cli()
