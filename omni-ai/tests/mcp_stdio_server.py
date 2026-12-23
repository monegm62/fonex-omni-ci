"""A one-tool MCP server over stdio, started by the stdio client test."""

from mcp.server.mcpserver import MCPServer

server = MCPServer("stdio-demo")


@server.tool()
def ping() -> str:
    """Answers pong."""
    return "pong"


if __name__ == "__main__":
    server.run("stdio")
