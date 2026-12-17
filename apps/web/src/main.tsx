import "@fontsource-variable/geist";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Gallery } from "./cards/Gallery";
import "./main.css";

// Until the screens land (U2), the app is the card gallery.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
