import { useEffect, useState } from "react";
import LoginScreen from "./components/LoginScreen.jsx";
import LocationsTab from "./components/LocationsTab.jsx";
import XmlTester from "./components/XmlTester.jsx";
import { loadSession, saveSession, setSessionEndedHandler } from "./api.js";

const TABS = [
  { id: "locations", label: "Locations & data" },
  { id: "xml", label: "Tally XML tester" }
];

export default function App() {
  const [session, setSession] = useState(loadSession);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("locations");

  useEffect(() => {
    // A 401 from the backend signs the user out; they sign in again themselves.
    setSessionEndedHandler((message) => {
      saveSession(null);
      setSession(null);
      setNotice(message);
    });
  }, []);

  function handleSignedIn(next) {
    saveSession(next);
    setSession(next);
    setNotice("");
  }

  function handleSignOut() {
    saveSession(null);
    setSession(null);
    setNotice("");
  }

  if (!session) {
    return <LoginScreen onSignedIn={handleSignedIn} notice={notice} />;
  }

  return (
    <div className="app">
      <header className="top">
        <div>
          <h1>Datalynkr relay test</h1>
          <p>Browser → backend → relay → agent → Tally and the agent&apos;s database</p>
        </div>
        <div className="user-box">
          <span className="muted">{session.name || session.email}</span>
          <button className="secondary" type="button" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <nav className="tabs">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`tab ${tab === item.id ? "active" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {tab === "locations" ? <LocationsTab /> : <XmlTester />}
    </div>
  );
}
