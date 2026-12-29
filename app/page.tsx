export default function Home() {
  return (
    <main>
      <h1>Connecteur MCP IMAP</h1>
      <p>
        Ce serveur permet à Claude de lire une boîte courriel et d&apos;y faire du ménage (déplacer, mettre à la corbeille), à l&apos;adresse <code>/api/mcp</code>. Il
        demande une connexion OAuth : sans jeton valide, il ne répond rien d&apos;autre qu&apos;un refus.
      </p>
    </main>
  );
}
