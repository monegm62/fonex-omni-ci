"""Custom-tool sandbox: parameter detection from source and isolated execution of tool calls.

Nothing here imports or executes the customer's code in the host process. Parameters are read
with ``ast``; a call runs in a child process (``bubblewrap`` in production).
"""
