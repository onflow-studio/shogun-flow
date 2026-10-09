import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./index.css";
import { watchLongTasks } from "./longtasks.ts";
import { applyWidth, readWidth } from "./rail.ts";

if (import.meta.env.DEV) watchLongTasks();
applyWidth(readWidth());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
