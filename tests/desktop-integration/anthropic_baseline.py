"""Expose four visual actions from Anthropic's reference client over stdio MCP."""
import asyncio
import json
import sys

from computer_use_demo.tools.computer import ComputerTool20251124


actions = ["screenshot", "left_click", "key", "type"]
tool = ComputerTool20251124()
definition = {
    "name": "computer",
    "description": (
        "Use the desktop visually. screenshot captures the current screen. left_click uses [x,y] "
        "in screenshot pixels. type inserts text. key sends a shortcut such as ctrl+s or Return. "
        "Every action can return a screenshot."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": actions},
            "coordinate": {"type": "array", "items": {"type": "integer"}, "minItems": 2, "maxItems": 2},
            "text": {"type": "string"},
        },
        "required": ["action"],
        "additionalProperties": False,
    },
}


async def invoke(params):
    try:
        args = params["arguments"]
        if params["name"] != "computer" or args.get("action") not in actions:
            raise ValueError("Unsupported action.")
        if args["action"] == "key" and not all(c.isalnum() or c in "+_-" for c in args.get("text", "")):
            raise ValueError("Invalid keyboard chord.")
        result = await tool(**args)
        content = []
        if result.output:
            content.append({"type": "text", "text": result.output})
        if result.error:
            content.append({"type": "text", "text": result.error})
        if result.base64_image:
            content.append({"type": "image", "data": result.base64_image, "mimeType": "image/png"})
        return {"content": content, "isError": bool(result.error)}
    except Exception as error:
        return {"content": [{"type": "text", "text": str(error)}], "isError": True}


async def serve():
    for line in sys.stdin:
        packet = json.loads(line)
        if "id" not in packet:
            continue
        response = {"jsonrpc": "2.0", "id": packet["id"]}
        method = packet["method"]
        if method == "initialize":
            response["result"] = {
                "protocolVersion": packet["params"]["protocolVersion"],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "anthropic-computer-demo", "version": "e8af19b8"},
            }
        elif method == "tools/list":
            response["result"] = {"tools": [definition]}
        elif method == "tools/call":
            response["result"] = await invoke(packet["params"])
        elif method == "ping":
            response["result"] = {}
        else:
            response["error"] = {"code": -32601, "message": "Method not found"}
        print(json.dumps(response, ensure_ascii=False), flush=True)


asyncio.run(serve())
