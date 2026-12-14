import { useState } from "react";
import { login } from "../api.js";

export default function LoginScreen({ onSignedIn, notice }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { data } = await login(email.trim(), password);
      if (!data.ok) {
        setError(data.error || "Sign-in failed");
        return;
      }
      setPassword("");
      onSignedIn({ token: data.token, email: data.email, name: data.name });
    } catch {
      setError("The backend could not be reached");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="panel login-card" onSubmit={handleSubmit}>
        <h1>Datalynkr relay test</h1>
        <p className="muted">Sign in with your portal account to see your locations.</p>
        {notice ? <p className="notice">{notice}</p> : null}
        <label htmlFor="email">Email</label>
        <input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label htmlFor="password" className="spaced">Password</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {error ? <p className="error-text spaced">{error}</p> : null}
        <div className="actions">
          <button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
    </div>
  );
}
