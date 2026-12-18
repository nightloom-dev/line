import "@fontsource-variable/geist";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Gallery } from "./cards/Gallery";
import "./main.css";
import { App } from "./screens/App";

// /gallery is the dev page with every card; anything else is the app.
createRoot(document.getElementById("root")!).render(
  <StrictMode>{location.pathname === "/gallery" ? <Gallery /> : <App />}</StrictMode>,
);
