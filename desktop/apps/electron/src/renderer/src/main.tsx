import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./styles.css";

document.documentElement.dataset.chrome = window.still?.chrome ?? "windows";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(
  <StrictMode>
    <TooltipProvider delayDuration={500}>
      <App />
    </TooltipProvider>
  </StrictMode>,
);
