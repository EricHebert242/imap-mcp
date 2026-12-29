# IMAP MCP connector (read-only)

A remote MCP server (Streamable HTTP, Next.js + `mcp-handler`) that lets Claude list, search and read an IMAP mailbox, protected by a built-in single-user OAuth 2.1 server. Read-only: no send, delete, move or flag tools, and mailboxes are opened with EXAMINE.

The full guide is in French: [README.fr.md](README.fr.md).

```bash
npm install
cp .env.example .env.local
npm run greenmail   # fake IMAP server for tests (Java 17+)
npm test
```
