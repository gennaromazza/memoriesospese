import { createRoot } from "react-dom/client";
import { Router } from "wouter";
import PublicHomepage from "../../src/pages/public/PublicHomepage";
import "../../src/index.css";

createRoot(document.getElementById("root")!).render(
  <Router>
    <PublicHomepage />
  </Router>,
);
