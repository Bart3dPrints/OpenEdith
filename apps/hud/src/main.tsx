import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("OpenEdith HUD could not find the root element.");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
