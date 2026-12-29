# IMAP MCP connector (read + cleanup)

A remote MCP server (Streamable HTTP, Next.js + `mcp-handler`) that lets Claude list, search and read an IMAP mailbox, and clean it up by moving emails to another folder or to the trash, protected by a built-in single-user OAuth 2.1 server. Reading opens mailboxes with EXAMINE; the two cleanup tools are marked destructive, move at most 50 emails per call, and never delete permanently, send, or change flags.

The full guide is in French: [README.fr.md](README.fr.md).

```bash
npm install
cp .env.example .env.local
npm run greenmail   # fake IMAP server for tests (Java 17+)
npm test
```
