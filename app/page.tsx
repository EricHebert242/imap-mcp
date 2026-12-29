export default function Home() {
  return (
    <main>
      <h1>Connecteur MCP IMAP</h1>
      <p>
        Ce serveur expose une boîte courriel en lecture seule à Claude, à l&apos;adresse <code>/api/mcp</code>. Il
        demande une connexion OAuth : sans jeton valide, il ne répond rien d&apos;autre qu&apos;un refus.
      </p>
    </main>
  );
}
