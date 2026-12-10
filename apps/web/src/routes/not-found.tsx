import { Link } from "react-router-dom";

export function NotFoundRoute() {
  return (
    <main>
      <h1>Page not found</h1>
      <p>The requested Voxa page does not exist.</p>
      <Link to="/">Back to start</Link>
    </main>
  );
}
