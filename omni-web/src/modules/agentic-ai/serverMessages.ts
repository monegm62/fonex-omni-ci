/**
 * omni-ai's English sentences the UI recognises (the API returns no error codes). Kept here
 * once: every view compares against these, and `format.ts` maps them to i18n keys.
 * Source of each: `omni-ai/app/...` as noted.
 */

// Knowledge Base (`app/kb/parsing.py`, `app/routers/knowledge_base.py`, `app/kb/stores.py`, `app/net.py`, `app/main.py`)
export const NO_DATA_ROWS =
  'This spreadsheet has no data rows. Add a header row and at least one row of data, then re-upload.';
export const UNSUPPORTED_SPREADSHEET = 'The spreadsheet format is not supported.';
export const FILE_TOO_LARGE = 'The file is larger than 20 MB';
export const UNPACKED_TOO_LARGE = 'The file is larger than 200 MB when unpacked';
export const FILE_TOO_HEAVY = 'The file is too large to read';
export const BODY_TOO_LARGE = 'The request body is larger than 20 MB';
export const ADDRESS_UNRESOLVED = 'The address could not be resolved';
export const COLUMNS_FIXED =
  'Column setup is fixed when you create a source. To change it, replace the file with one that has the same columns, or delete this source and create a new one.';
export const SOURCE_ALREADY_SYNCING = 'This source is already syncing';
export const SYNCS_FROM_STORE = 'This source syncs from its store';
export const SYNC_COOLDOWN = 'Wait 10 minutes after the last sync before you sync again.';
export const PRODUCTS_JSON_URL =
  'URL must be a direct link to /products.json (e.g. https://store.com/products.json)';
export const SEARCH_COLUMN_REQUIRED = 'At least one column should be marked as Search';
export const STORE_REDIRECT = /^The store redirects to (.+); use that address$/;
export const TOKEN_REFUSED = 'Enter the integration access token';
export const PUBLIC_CATALOGUE_REFUSED =
  'The store refused public catalogue access; ask the store administrator to allow this server or provide an integration token';

// MCP servers (`app/routers/mcps.py`, `app/mcp/sync.py`)
export const SERVER_ALREADY_SYNCING = 'This server is already syncing';
export const URL_REQUIRED = 'URL is required';
export const INVALID_URL = 'Enter a valid http:// or https:// URL';
export const DUPLICATE_NAME = 'Duplicate name';
export const HEADER_NAMES_UNIQUE = 'Header names must be unique';
export const BROKEN_SERVER_NOTICE = 'Tools on this server do not run until it is fixed in MCP settings.';

// Test Chat (`app/routers/test_console.py`)
export const PENDING_APPROVAL = 'Approve or reject the pending tool call first';

// A held call decided from the inbox (`app/runtime/approvals.py`, `channel.py`, `route_to_agent.py`, `app/routers/inbox_approvals.py`)
export const APPROVAL_DECIDED = 'This call was already approved or rejected';
export const APPROVAL_EXPIRED = 'This call waited more than 24 hours';
export const FLOW_APPROVAL_EXPIRED = 'This call was not decided in time';
export const APPROVAL_STUCK = 'The decision was recorded but its reply did not finish';
export const APPROVAL_RUNNING = 'This call is still running';
export const APPROVAL_INACTIVE = 'The AI Agent is not active';
export const CONVERSATION_CLOSED = 'The conversation was closed or handed over';

// Custom tools (`app/routers/custom_tools.py`, `app/custom_tools.py`, `app/sandbox/*`)
export const TOOL_NAME_RULE = 'Use up to 64 letters, numbers, hyphens or underscores, no spaces.';
export const CODE_SYNTAX = 'Fix the errors in the code.';
export const PICK_ENTRY = 'Select an entry function to see its parameters.';
export const NO_PARAMETERS = 'This function takes no parameters.';
export const LAST_GOOD_PARAMETERS =
  "Your code has a syntax error, so these parameters are from the last version that didn't.";
export const LAST_GOOD_FUNCTIONS = "Your code has a syntax error, so this list is from the last version that didn't.";
export const UNSUPPORTED_TYPE = 'This parameter type is not supported.';
export const JAVASCRIPT_UNAVAILABLE = 'JavaScript tools are not available yet. Write this tool in Python.';
export const BAD_ARGUMENTS = 'Check the parameters. A value is empty or invalid.';
export const TEST_UNSAVED = 'You have unsaved changes. Please save first before testing.';
export const NO_PACKAGES = 'No packages available';
export const AUTO_INJECTED = 'Auto injected';
export const SECRETS_UNIQUE = 'Secret names must be unique';
export const NAME_REQUIRED = 'Name is required';
export const LANGUAGE_REQUIRED = 'Language is required';
export const SOURCE_REQUIRED = 'Source code is required';
export const ENTRY_REQUIRED = 'Entry function is required';
export const VALUE_REQUIRED = 'Value is required';
