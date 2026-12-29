export default function Home() {
  return (
    <main>
      <h1>IMAP MCP connector</h1>
      <p>
        This server lets Claude read a mailbox and clean it up (move emails, put them in the trash) at{' '}
        <code>/api/mcp</code>. It requires an OAuth sign-in: without a valid token, every request is refused.
      </p>
    </main>
  );
}
