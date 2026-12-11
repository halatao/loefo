"""Log scoped upstream failures from the disposable X11 smoke session."""
import json
import subprocess
import sys

with subprocess.Popen([sys.argv[1], "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as backend:
    def request(sequence, method, params):
        record = {"jsonrpc": "2.0", "id": sequence, "method": method, "params": params}
        backend.stdin.write(json.dumps(record) + "\n")
        backend.stdin.flush()
        while True:
            result = json.loads(backend.stdout.readline())
            if result.get("id") == sequence:
                return result.get("result", result)

    def invoke(sequence, tool, args):
        packet = request(sequence, "tools/call", {"name": tool, "arguments": args})
        if "structuredContent" in packet:
            data = packet["structuredContent"]
        else:
            text = next(block["text"] for block in packet["content"] if block["type"] == "text")
            try:
                data = json.loads(text)
            except ValueError:
                data = {"message": text}
        fields = ["ok", "error", "message", "accessibility_error", "window_error", "snapshot_id", "tree_scoped"]
        print(tool, {key: data[key] for key in fields if key in data}, flush=True)
        return data

    request(1, "initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "release-diagnostics", "version": "1"}})
    backend.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    backend.stdin.flush()
    windows = invoke(2, "list_windows", {}).get("windows", [])
    editor = next((w for w in windows if w.get("title") == "Loefo QA editor"), None)
    if editor:
        target = {"window_id": editor["window_id"]}
        invoke(3, "activate_window", target)
        invoke(4, "get_app_state", {**target, "include_screenshot": False, "max_nodes": 30})
    backend.stdin.close()
